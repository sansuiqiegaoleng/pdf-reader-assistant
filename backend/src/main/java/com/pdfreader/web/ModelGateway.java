package com.pdfreader.web;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Set;

@Component
class ModelGateway {
    private final HttpClient client = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(4))
            .version(HttpClient.Version.HTTP_1_1)
            .followRedirects(HttpClient.Redirect.NEVER)
            .build();
    private final URI base;
    private final String token;

    ModelGateway(@Value("${reader.model-url}") String modelUrl, @Value("${reader.model-token}") String token) {
        base = URI.create(modelUrl);
        if (!"http".equals(base.getScheme()) || base.getHost() == null ||
                !Set.of("127.0.0.1", "localhost").contains(base.getHost()) ||
                base.getUserInfo() != null || base.getQuery() != null || base.getFragment() != null) {
            throw new IllegalArgumentException("Python 模型服务必须使用本机 HTTP 地址");
        }
        this.token = token;
    }

    ModelStatus status() {
        try {
            var reply = client.send(request("/internal/health", Duration.ofSeconds(5)).GET().build(),
                    HttpResponse.BodyHandlers.discarding());
            boolean ready = reply.statusCode() == 200;
            boolean configured = ready && reply.headers().firstValue("X-Reader-Key-Configured").orElse("").equals("true");
            return new ModelStatus(ready, configured);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            return new ModelStatus(false, false);
        } catch (IOException error) {
            return new ModelStatus(false, false);
        }
    }

    HttpResponse<InputStream> stream(String path, byte[] body, String authorization) throws IOException, InterruptedException {
        var request = request(path, Duration.ofSeconds(150))
                .header("Content-Type", "application/json")
                .header("Accept", "text/event-stream")
                .POST(HttpRequest.BodyPublishers.ofByteArray(body));
        if (authorization != null) request.header("Authorization", authorization);
        return client.send(request.build(), HttpResponse.BodyHandlers.ofInputStream());
    }

    HttpResponse<byte[]> transcribe(byte[] pcm) throws IOException, InterruptedException {
        var request = request("/internal/transcribe", Duration.ofSeconds(45))
                .header("Content-Type", "application/octet-stream")
                .POST(HttpRequest.BodyPublishers.ofByteArray(pcm)).build();
        return client.send(request, HttpResponse.BodyHandlers.ofByteArray());
    }

    private HttpRequest.Builder request(String path, Duration timeout) {
        return HttpRequest.newBuilder(base.resolve(path)).timeout(timeout)
                .header("X-Reader-Internal-Token", token);
    }

    record ModelStatus(boolean ready, boolean configured) {}
}
