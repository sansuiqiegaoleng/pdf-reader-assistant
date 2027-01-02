package com.pdfreader.web;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

@RestController
@RequestMapping("/api")
class ReaderApi {
    private static final int MAX_BODY = 10 * 1024 * 1024;
    private static final Pattern BEARER = Pattern.compile("Bearer [!-~]{1,300}");
    private static final MediaType JSON_UTF8 = MediaType.parseMediaType("application/json;charset=UTF-8");
    private static final Set<Integer> MODEL_ERRORS = Set.of(400, 401, 402, 403, 413, 415, 422, 429, 502, 503, 504);
    private final ModelGateway model;

    ReaderApi(ModelGateway model) {
        this.model = model;
    }

    @GetMapping("/config")
    ResponseEntity<Map<String, Object>> config() {
        var status = model.status();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(Map.of(
                "app", "pdf-reading-assistant",
                "configured", status.configured(),
                "modelAvailable", status.ready()));
    }

    @PostMapping(value = "/transcribe", consumes = MediaType.APPLICATION_OCTET_STREAM_VALUE)
    ResponseEntity<byte[]> transcribe(HttpServletRequest request) throws IOException {
        if (!("http://" + request.getHeader("Host")).equals(request.getHeader("Origin"))) {
            return ResponseEntity.status(403).build();
        }
        int limit = 16000 * 2 * 31;
        byte[] pcm = request.getInputStream().readNBytes(limit + 1);
        if (pcm.length > limit) return ResponseEntity.status(413).build();
        try {
            var reply = model.transcribe(pcm);
            return ResponseEntity.status(reply.statusCode()).contentType(JSON_UTF8)
                    .cacheControl(CacheControl.noStore()).body(reply.body());
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            return ResponseEntity.status(503).build();
        }
    }

    @PostMapping("/answer")
    ResponseEntity<StreamingResponseBody> answer(HttpServletRequest request) {
        return stream(request, "/internal/answer");
    }

    @PostMapping("/translate")
    ResponseEntity<StreamingResponseBody> translate(HttpServletRequest request) {
        return stream(request, "/internal/translate");
    }

    private ResponseEntity<StreamingResponseBody> stream(HttpServletRequest request, String modelPath) {
        if (!("http://" + request.getHeader("Host")).equals(request.getHeader("Origin"))) {
            return failure(403, "请求来源无效。");
        }
        var contentType = request.getContentType();
        try {
            if (contentType == null || !MediaType.APPLICATION_JSON.isCompatibleWith(MediaType.parseMediaType(contentType))) {
                return failure(415, "请发送 JSON 请求。");
            }
        } catch (IllegalArgumentException invalid) {
            return failure(415, "请发送 JSON 请求。");
        }
        String authorization = request.getHeader("Authorization");
        if (authorization != null && !BEARER.matcher(authorization).matches()) {
            return failure(401, "API 密钥格式无效。");
        }
        if (request.getContentLengthLong() > MAX_BODY) return failure(413, "请求过大，请缩小选区。");

        try {
            byte[] body = request.getInputStream().readNBytes(MAX_BODY + 1);
            if (body.length > MAX_BODY) return failure(413, "请求过大，请缩小选区。");
            var upstream = model.stream(modelPath, body, authorization);
            var stream = upstream.body();
            if (upstream.statusCode() != 200 || !upstream.headers().firstValue("Content-Type")
                    .orElse("").startsWith("text/event-stream")) {
                try (stream) {
                    if (!MODEL_ERRORS.contains(upstream.statusCode())) {
                        return failure(502, "模型服务返回了异常响应。");
                    }
                    byte[] error = stream.readNBytes(16384);
                    return ResponseEntity.status(upstream.statusCode()).contentType(JSON_UTF8)
                            .cacheControl(CacheControl.noStore()).body(output -> output.write(error));
                }
            }
            return ResponseEntity.ok().contentType(MediaType.TEXT_EVENT_STREAM)
                    .header("Cache-Control", "no-cache, no-transform")
                    .body(output -> {
                        try (stream) {
                            byte[] buffer = new byte[8192];
                            int count;
                            while ((count = stream.read(buffer)) != -1) {
                                output.write(buffer, 0, count);
                                output.flush();
                            }
                        }
                    });
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            return failure(503, "模型请求已中止。请重试。");
        } catch (IOException exception) {
            return failure(502, "无法连接本机模型服务，请检查服务是否启动。");
        }
    }

    private ResponseEntity<StreamingResponseBody> failure(int status, String message) {
        byte[] json = ("{\"error\":\"" + message + "\"}").getBytes(StandardCharsets.UTF_8);
        return ResponseEntity.status(status).contentType(JSON_UTF8).cacheControl(CacheControl.noStore())
                .body(output -> output.write(json));
    }
}
