package com.pdfreader.startup;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;

final class LocalProcesses implements AutoCloseable {
    private static final boolean WINDOWS = System.getProperty("os.name").startsWith("Windows");
    private final Set<Process> children = new LinkedHashSet<>();
    private boolean closed;

    synchronized Process start(ProcessBuilder builder) throws IOException {
        if (closed) throw new IOException("启动已取消。");
        var process = builder.start();
        children.add(process);
        return process;
    }

    void run(String operation, Path directory, List<String> command) throws IOException, InterruptedException {
        var builder = new ProcessBuilder(command).directory(directory.toFile()).inheritIO();
        builder.environment().put("PATH", String.join(java.io.File.pathSeparator, searchPath()));
        builder.environment().remove("DEEPSEEK_API_KEY");
        builder.environment().remove("MODEL_SERVICE_TOKEN");
        var process = start(builder);
        try {
            if (!process.waitFor(Duration.ofMinutes(10).toMillis(), TimeUnit.MILLISECONDS)) {
                throw new IOException(operation + "超时。");
            }
            if (process.exitValue() != 0) throw new IOException(operation + "失败，退出码 " + process.exitValue() + "。");
        } finally {
            if (process.isAlive()) stop(process);
            forget(process);
        }
    }

    synchronized void forget(Process process) {
        children.remove(process);
    }

    static List<String> command(String executable, String... args) {
        var command = new ArrayList<String>();
        command.add(executable);
        command.addAll(List.of(args));
        return command;
    }

    static String executable(String value) throws IOException {
        if (value.contains("/") || value.contains("\\")) {
            var path = Path.of(value).toAbsolutePath();
            if (Files.isExecutable(path) && Files.isRegularFile(path)) return path.toString();
        } else {
            var names = WINDOWS && !value.contains(".")
                    ? List.of(value + ".exe", value + ".cmd", value + ".bat", value)
                    : List.of(value);
            for (var directory : searchPath()) {
                if (directory.isBlank()) continue;
                for (var name : names) {
                    var path = Path.of(directory, name).toAbsolutePath();
                    if (Files.isExecutable(path) && Files.isRegularFile(path)) return path.toString();
                }
            }
        }
        throw new IOException("找不到 " + value + "，请检查本机工具的安装路径。");
    }

    private static Set<String> searchPath() {
        var paths = new LinkedHashSet<String>();
        var inherited = System.getenv("PATH");
        if (inherited != null) paths.addAll(List.of(inherited.split(java.io.File.pathSeparator)));
        if (!WINDOWS) {
            paths.add(Path.of(System.getProperty("user.home"), ".local", "bin").toString());
            paths.addAll(List.of("/opt/homebrew/bin", "/usr/local/bin", "/opt/anaconda3/bin"));
            if (System.getProperty("os.name").startsWith("Mac")) paths.remove("/usr/bin");
            paths.add("/usr/bin");
        }
        paths.removeIf(String::isBlank);
        return paths;
    }

    @Override
    public void close() {
        List<Process> running;
        synchronized (this) {
            if (closed) return;
            closed = true;
            running = new ArrayList<>(children);
            children.clear();
        }
        running.reversed().forEach(LocalProcesses::stop);
    }

    private static void stop(Process process) {
        try {
            process.getOutputStream().close();
        } catch (IOException ignored) {
            // The process may already have closed its input.
        }
        try {
            if (process.waitFor(4, TimeUnit.SECONDS)) return;
            var descendants = process.descendants().toList();
            descendants.forEach(ProcessHandle::destroy);
            process.destroy();
            if (!process.waitFor(2, TimeUnit.SECONDS)) process.destroyForcibly();
            descendants.stream().filter(ProcessHandle::isAlive).forEach(ProcessHandle::destroyForcibly);
        } catch (InterruptedException interrupted) {
            process.descendants().forEach(ProcessHandle::destroyForcibly);
            process.destroyForcibly();
            Thread.currentThread().interrupt();
        }
    }
}
