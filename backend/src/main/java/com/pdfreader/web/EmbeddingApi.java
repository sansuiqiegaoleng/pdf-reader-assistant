package com.pdfreader.web;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Properties;

@RestController
class EmbeddingApi {
    private static final String KEY = "SILICONFLOW_API_KEY";
    private static final String MODEL = "Qwen/Qwen3-VL-Embedding-8B";
    private static final URI ENDPOINT = URI.create("https://api.siliconflow.cn/v1/embeddings");
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(8))
            .followRedirects(HttpClient.Redirect.NEVER).build();
    private final ObjectMapper json;
    private final Path envFile;

    EmbeddingApi(ObjectMapper json, @Value("${reader.env-file}") String envFile) {
        this.json = json;
        this.envFile = Path.of(envFile);
    }

    private String key() throws IOException {
        String key = System.getenv(KEY);
        if (key != null && !key.isBlank()) return key.strip();
        if (!Files.isRegularFile(envFile)) return "";
        var env = new Properties();
        try (var reader = Files.newBufferedReader(envFile)) {
            env.load(reader);
        }
        return env.getProperty(KEY, "").strip().replaceAll("^[\"']|[\"']$", "");
    }

    record Query(List<String> input) {}
    record Item(int index, float[] embedding) {}
    record Batch(List<Item> data) {}

    @PostMapping(value = "/api/embeddings", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<?> embed(HttpServletRequest request, @RequestBody Query query)
            throws IOException, InterruptedException {
        if (!("http://" + request.getHeader("Host")).equals(request.getHeader("Origin"))) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        }
        if (query.input == null || query.input.isEmpty() || query.input.size() > 8
                || query.input.stream().anyMatch(text -> text == null || text.isBlank() || text.length() > 6000)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        }
        var token = key();
        if (token.isBlank()) return failure(503, "未配置 SILICONFLOW_API_KEY");
        var body = json.writeValueAsBytes(Map.of("model", MODEL, "input", query.input));
        var upstream = HttpRequest.newBuilder(ENDPOINT).timeout(Duration.ofSeconds(40))
                .header("Authorization", "Bearer " + token).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(body)).build();
        HttpResponse<byte[]> response;
        try {
            response = client.send(upstream, HttpResponse.BodyHandlers.ofByteArray());
        } catch (java.net.http.HttpTimeoutException timeout) {
            return failure(504, "连接硅基流动超时");
        } catch (IOException network) {
            return failure(502, "无法连接硅基流动，请检查网络");
        }
        if (response.statusCode() != 200) {
            int status = response.statusCode();
            String reason = switch (status) {
                case 400, 413, 422 -> "输入长度、格式或批量大小不符合要求";
                case 401 -> "密钥无效或已失效";
                case 402 -> "账户余额不足";
                case 403 -> "账户或模型访问受限";
                case 404 -> "找不到模型或接口";
                case 429 -> "请求限流";
                default -> "上游服务异常";
            };
            return failure(status >= 400 && status < 500 ? status : 502,
                    "硅基流动 HTTP " + status + " · " + reason);
        }
        Batch batch;
        try {
            batch = json.readValue(response.body(), Batch.class);
        } catch (tools.jackson.core.JacksonException invalid) {
            return failure(502, "硅基流动返回格式异常");
        }
        var items = batch == null ? null : batch.data();
        var vectors = new float[query.input.size()][];
        var invalid = failure(502, "硅基流动返回的向量数量、索引或维度异常");
        if (items == null || items.size() != vectors.length) return invalid;
        for (var item : items) {
            if (item == null || item.index < 0 || item.index >= vectors.length || vectors[item.index] != null
                    || item.embedding == null || item.embedding.length != 4096) return invalid;
            vectors[item.index] = item.embedding;
        }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(vectors);
    }

    private ResponseEntity<?> failure(int status, String reason) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).body(Map.of("error", reason));
    }
}
