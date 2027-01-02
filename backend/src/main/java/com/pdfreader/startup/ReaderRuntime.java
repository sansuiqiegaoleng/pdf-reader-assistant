package com.pdfreader.startup;

import java.awt.Desktop;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

public final class ReaderRuntime implements AutoCloseable {
    private static final List<String> MODEL_FILES = List.of("app.py", "deepseek.py", "managed.py", "speech.py", "requirements.txt");
    private final LocalProcesses processes = new LocalProcesses();
    private final AtomicBoolean closing = new AtomicBoolean();
    private Path runtimeDirectory;
    private Process model;

    public Map<String, Object> prepare() throws IOException, InterruptedException {
        var packagedPage = ReaderRuntime.class.getResource("/static/index.html");
        var workspace = findWorkspace();
        boolean usePackagedPage = packagedPage != null && (!"file".equals(packagedPage.getProtocol()) || workspace == null);
        if (!usePackagedPage && workspace == null) {
            throw new IOException("找不到项目的 Vue 源码。请在项目目录运行，或使用 Maven 打包后的 JAR。");
        }

        var runtime = createRuntimeDirectory();
        var modelSource = usePackagedPage ? extractModel(runtime) : workspace.resolve("model-service");
        var python = PythonModel.checkInterpreter(modelSource, processes);
        var frontend = usePackagedPage ? null : buildFrontend(workspace.resolve("frontend"), runtime.resolve("web"));

        var running = PythonModel.start(modelSource, python, processes);
        model = running.process();
        var configuration = new HashMap<String, Object>();
        configuration.put("reader.model-url", running.url());
        configuration.put("reader.model-token", running.token());
        var root = workspace == null ? Path.of("").toAbsolutePath() : workspace;
        configuration.put("reader.env-file", root.resolve(".env").toString());
        configuration.put("reader.library-default", root.resolve("资料").toString());
        if (frontend != null) {
            configuration.put("spring.web.resources.static-locations", frontend.toUri().toASCIIString());
        }
        return Map.copyOf(configuration);
    }

    public void onModelExit(Runnable action) {
        model.onExit().thenRun(() -> {
            if (!closing.get()) action.run();
        });
    }

    @Override
    public void close() {
        if (!closing.compareAndSet(false, true)) return;
        processes.close();
        synchronized (this) {
            if (runtimeDirectory == null) return;
            try (var files = Files.walk(runtimeDirectory)) {
                Iterator<Path> paths = files.sorted(Comparator.reverseOrder()).iterator();
                while (paths.hasNext()) Files.deleteIfExists(paths.next());
            } catch (IOException | UncheckedIOException failure) {
                System.err.println("无法清理本次启动的临时文件：" + failure.getMessage());
            }
        }
    }

    private static Path findWorkspace() throws IOException {
        String override = System.getenv("READER_PROJECT_ROOT");
        if (override != null && !override.isBlank()) {
            var root = Path.of(override).toAbsolutePath().normalize();
            if (!isWorkspace(root)) throw new IOException("READER_PROJECT_ROOT 没有指向 PDF 阅读助手的项目目录。");
            return root;
        }
        for (Path current = Path.of("").toAbsolutePath(); current != null; current = current.getParent()) {
            if (isWorkspace(current)) return current;
        }
        return null;
    }

    private static boolean isWorkspace(Path root) {
        return Files.isRegularFile(root.resolve("frontend/package.json"))
                && Files.isRegularFile(root.resolve("model-service/requirements.txt"));
    }

    private synchronized Path createRuntimeDirectory() throws IOException {
        if (closing.get()) throw new IOException("启动已取消。");
        runtimeDirectory = Files.createTempDirectory("pdf-reader-");
        return runtimeDirectory;
    }

    private Path buildFrontend(Path frontend, Path destination) throws IOException, InterruptedException {
        var node = LocalProcesses.executable("node");
        processes.run("检查本机 Vue 依赖", frontend,
                LocalProcesses.command(node, "scripts/check-dependencies.mjs"));
        System.out.println("正在用项目已安装的依赖构建 Vue 页面…");
        processes.run("构建 Vue 页面", frontend,
                LocalProcesses.command(node, "node_modules/vite/bin/vite.js", "build",
                        "--outDir", destination.toString(), "--emptyOutDir"));
        if (!Files.isRegularFile(destination.resolve("index.html"))
                || !Files.isRegularFile(destination.resolve("vendor/pdfjs/pdf.worker.min.mjs"))) {
            throw new IOException("Vue 构建缺少首页或 PDF 渲染组件。");
        }
        return destination;
    }

    private static Path extractModel(Path runtime) throws IOException {
        var destination = Files.createDirectory(runtime.resolve("model-service"));
        for (var name : MODEL_FILES) {
            try (var source = ReaderRuntime.class.getResourceAsStream("/model-service/" + name)) {
                if (source == null) throw new IOException("找不到内置的 Python 模型服务。请重新运行 Maven 打包。");
                Files.copy(source, destination.resolve(name));
            }
        }
        return destination;
    }

    public static void openBrowser(String address) {
        try {
            if (Desktop.isDesktopSupported() && Desktop.getDesktop().isSupported(Desktop.Action.BROWSE)) {
                Desktop.getDesktop().browse(URI.create(address));
                return;
            }
            String os = System.getProperty("os.name");
            var command = os.startsWith("Mac") ? List.of("/usr/bin/open", address)
                    : os.startsWith("Windows") ? List.of("rundll32", "url.dll,FileProtocolHandler", address)
                    : List.of(LocalProcesses.executable("xdg-open"), address);
            new ProcessBuilder(command).redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .redirectError(ProcessBuilder.Redirect.DISCARD).start();
        } catch (IOException | UnsupportedOperationException ignored) {
            // The server is ready and the terminal already shows its address.
        }
    }
}
