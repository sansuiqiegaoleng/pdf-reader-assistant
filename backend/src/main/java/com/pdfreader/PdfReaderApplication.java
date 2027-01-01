package com.pdfreader;

import com.pdfreader.startup.ReaderRuntime;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.ApplicationListener;
import org.springframework.context.event.ContextClosedEvent;
import org.springframework.core.env.MapPropertySource;

import java.io.IOException;

@SpringBootApplication
public class PdfReaderApplication {
    public static void main(String[] args) {
        var runtime = new ReaderRuntime();
        Runtime.getRuntime().addShutdownHook(new Thread(runtime::close, "pdf-reader-shutdown"));
        try {
            var configuration = runtime.prepare();
            var application = new SpringApplication(PdfReaderApplication.class);
            if (System.getProperty("os.name", "").startsWith("Windows")) application.setHeadless(false);
            application.addInitializers(context -> {
                context.getEnvironment().getPropertySources()
                        .addFirst(new MapPropertySource("pdfReaderRuntime", configuration));
                context.addApplicationListener((ApplicationListener<ContextClosedEvent>) event -> runtime.close());
            });
            var context = application.run(args);
            runtime.onModelExit(() -> {
                System.err.println("Python 模型服务已退出，正在关闭 PDF 阅读助手。");
                context.close();
            });
            var environment = context.getEnvironment();
            String port = environment.getRequiredProperty("local.server.port");
            String address = "http://127.0.0.1:" + port + "/";
            System.out.println("PDF 阅读助手已就绪  " + address);
            if (environment.getProperty("reader.open-browser", Boolean.class, true)) {
                ReaderRuntime.openBrowser(address);
            }
        } catch (InterruptedException interrupted) {
            runtime.close();
            Thread.currentThread().interrupt();
            throw new IllegalStateException("PDF 阅读助手启动被中断。", interrupted);
        } catch (IOException | RuntimeException failure) {
            runtime.close();
            throw new IllegalStateException("PDF 阅读助手启动失败：" + failure.getMessage(), failure);
        }
    }
}
