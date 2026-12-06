package com.pdfreader.startup;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.HexFormat;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

record PythonModel(Process process, String url, String token) {
    private static final String PORT_PREFIX = "PDF_READER_MODEL_PORT=";
    private static final boolean WINDOWS = System.getProperty("os.name").startsWith("Windows");

    private static final String INTERPRETER_CHECK = """
            import sys

            if sys.version_info < (3, 11):
                sys.exit(f"需要 Python 3.11 或更新版，当前解释器是 {sys.executable} ({sys.version.split()[0]})。")

            try:
                import managed
            except ImportError as error:
                sys.exit(f"本机 Python 依赖检查失败：{error}。请为 {sys.executable} 安装 model-service/requirements.txt 中的依赖。")

            print(f"使用本机 Python：{sys.executable} ({sys.version.split()[0]})", flush=True)
            """;

    static String checkInterpreter(Path source, LocalProcesses processes) throws IOException, InterruptedException {
        String selection = System.getenv("READER_PYTHON");
        if (selection == null || selection.isBlank()) selection = WINDOWS ? "python" : "python3";
        String python = LocalProcesses.executable(selection);
        processes.run("检查本机 Python 环境", source,
                LocalProcesses.command(python, "-B", "-c", INTERPRETER_CHECK));
        return python;
    }

    static PythonModel start(Path source, String python, LocalProcesses processes)
            throws IOException, InterruptedException {
        var random = new byte[32];
        new SecureRandom().nextBytes(random);
        String token = HexFormat.of().formatHex(random);
        var command = new ProcessBuilder(python, "-B", "-u", "managed.py")
                .directory(source.toFile()).redirectError(ProcessBuilder.Redirect.INHERIT);
        command.environment().put("MODEL_SERVICE_TOKEN", token);
        var process = processes.start(command);
        var announcedPort = new CompletableFuture<Integer>();
        process.onExit().thenRun(() -> announcedPort.completeExceptionally(new IOException("Python 模型服务提前退出。")));
        Thread.ofVirtual().name("reader-model-output").start(() -> readPort(process, announcedPort));

        final int port;
        try {
            port = announcedPort.get(25, TimeUnit.SECONDS);
        } catch (ExecutionException failure) {
            throw new IOException("Python 模型服务未能启动，请查看终端日志。", failure.getCause());
        } catch (TimeoutException failure) {
            throw new IOException("等待 Python 模型服务绑定端口超时。", failure);
        }

        String url = "http://127.0.0.1:" + port;
        awaitHealth(process, url, token);
        System.out.println("Python 模型服务已就绪  " + url);
        return new PythonModel(process, url, token);
    }

    private static void readPort(Process process, CompletableFuture<Integer> announcedPort) {
        try (var output = process.inputReader(StandardCharsets.UTF_8)) {
            for (String line; (line = output.readLine()) != null;) {
                if (line.startsWith(PORT_PREFIX)) {
                    int port = Integer.parseInt(line.substring(PORT_PREFIX.length()));
                    if (port < 1 || port > 65535) throw new IOException("模型服务返回了无效端口。");
                    announcedPort.complete(port);
                } else {
                    System.out.println(line);
                }
            }
        } catch (IOException | NumberFormatException failure) {
            announcedPort.completeExceptionally(failure);
        }
    }

    private static void awaitHealth(Process process, String url, String token)
            throws IOException, InterruptedException {
        try (var client = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
                .connectTimeout(Duration.ofSeconds(1)).build()) {
            var request = HttpRequest.newBuilder(URI.create(url + "/internal/health"))
                    .timeout(Duration.ofSeconds(1)).header("X-Reader-Internal-Token", token).GET().build();
            long deadline = System.nanoTime() + Duration.ofSeconds(25).toNanos();
            while (System.nanoTime() < deadline) {
                if (!process.isAlive()) throw new IOException("Python 模型服务提前退出。");
                try {
                    if (client.send(request, HttpResponse.BodyHandlers.discarding()).statusCode() == 200) return;
                } catch (IOException pending) {
                    // An open listening socket may precede the ASGI startup completing.
                }
                Thread.sleep(150);
            }
        }
        throw new IOException("Python 模型服务没有通过健康检查。");
    }
}
