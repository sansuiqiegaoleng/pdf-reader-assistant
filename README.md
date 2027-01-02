# PDF 阅读助手

项目需要 **JDK 21 或更新版**、**Maven 3.6.3 或更新版**、**Node.js 22.13 或更新版**和 **Python 3.11 或更新版**。

## 在 VS Code 中运行

用 **文件 → 打开文件夹** 打开项目根目录。打开 `backend/src/main/java/com/pdfreader/PdfReaderApplication.java`，点 `main` 上方的 **Run**。也可以在「运行和调试」选择 **PdfReaderApplication** 后按 F5。

Java 主类直接使用本机 Python 和 `frontend/node_modules` 中已安装的依赖。每次 Run 都会把当前 Vue 源码构建到本次运行的临时目录，然后启动 Python 模型服务和 Spring Boot。就绪后会打开 [阅读助手](http://127.0.0.1:17321/)。停止 Java 会同时结束模型服务并清理临时文件。

如果换了电脑或启动时报缺少依赖，从项目根目录执行一次以下命令，再回 VS Code 点 Run。若用 `READER_PYTHON` 指定了解释器，安装 Python 依赖时也用同一个解释器。

~~~sh
npm --prefix frontend ci
python3 -m pip install -r model-service/requirements.txt
~~~

在 VS Code 也可以按 **⌘⇧B**（Windows 或 Linux 为 **Ctrl+Shift+B**）运行同一个 Java 主类。对应的终端命令是：

~~~sh
mvn -f backend/pom.xml -DskipFrontend spring-boot:run
~~~

## 本机语音输入

安装 Python 依赖后，在项目根目录运行一次 `python model-service/speech.py`（Windows 项目虚拟环境可用 `.\.venv\Scripts\python.exe model-service/speech.py`）。脚本从 [Hugging Face](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17) 下载约 239 MB 的模型和词表，校验后保存在用户目录的 `.cache/pdf-reader/sensevoice-20240717`。

打开文档，在阅读区或空白提问框按住 **V**，看到“正在听”后说话。松开或录满 30 秒后，[sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 在本机使用 [SenseVoice](https://github.com/FunAudioLLM/SenseVoice) 转写中文。录音和识别期间可按 **Esc** 取消。识别结果会追加到提问框，可编辑后按 **Enter** 或点发送。音频仅在本机内存中处理，发送前不会将转写文字交给 Agent。

## 架构

| 目录 | 负责的功能 |
| --- | --- |
| **frontend/** | Vue 3 和 Vite。用 PDF.js 在浏览器内渲染、截取 PDF，提供页内文字批注、手写、高亮、撤销、右键编辑和导出。设置、问答与布局也在这里管理。 |
| **backend/** | Java 21、Spring Boot、Maven。管理应用启动和退出，保存项目资料里的 PDF 和批注，并向 Python 服务转发 SSE。 |
| **model-service/** | Python、FastAPI、HTTPX。校验问答和翻译请求，并调用 DeepSeek Flash。 |

浏览器渲染 PDF，由 Spring Boot 把原文、批注和更新后的副本保存到本机项目资料。问答向 DeepSeek 发送选区截图、提示词及相关对话，自动翻译只发送选中的文本。Java 和 Python 的连接留在本机。

## 配置与使用

- 点 **打开文件** 或将多个文件一起拖入窗口，即可并排阅读、分别翻页和缩放。支持 PDF、Markdown（MD、Markdown）、TXT、Word（DOC、DOCX）和图片（JPG、JPEG、PNG、WebP、GIF、BMP、AVIF、ICO）。
- Markdown、TXT 和 Word 在本机直接解析为连续滚动的正文，图片直接在浏览器中显示。资料库按原格式保存这些文件，批注单独保存在 `资料/.reader`，下次从 **资料** 打开可继续编辑。Markdown 外部图片显示替代文字，DOCX 支持基本样式和内嵌图片，旧版 DOC 主要读取正文。图片支持框选问答，未做文字识别。
- 左右拖动两份 PDF 之间的分隔条，可调整相邻文档各占的宽度。双击分隔条可平分宽度。也可用 Tab 聚焦分隔条，再按 **← / →** 调整。
- 点击文档栏可切换当前文档，方向键和批注栏会跟随切换。问答里的页码会跳回选区所在的 PDF。点文档右上角的关闭按钮可单独关闭它。
- 在右上角 **设置** 填写 API 密钥及全局提示词。也可以在启动前设置 `DEEPSEEK_API_KEY` 环境变量，Java 启动模型服务时会传递该密钥。
- PDF 下方一栏显示快捷键提示、居中的翻页控件和缩放按钮。按 **↑ / ←** 返回上一页，按 **↓ / →** 前往下一页。
- 可在 **设置 → 快捷键** 中点击按键并录入新组合，按 Delete 清除，保存后在当前浏览器生效。下文列出默认按键。
- 拖动 PDF 页面右下角的手柄可连续等比缩放，双击手柄恢复适应宽度。左侧全屏时也可以拖动手柄。
- 默认处于 **浏览**。拖选或双击选中外文，译文会自动显示在阅读区。按住 **Control** 拖框，截图会放入问答输入框。补充提示词后按 **Enter** 发送，按 **Esc** 可取消正在拖动的框或撤掉未发送的选区。
- 按 **Control+M** 进入高亮模式，按 **Control+N** 进入文字批注模式，**Esc** 退出。Windows 和 Linux 的浏览器上也可单按 **M** 或 **N**。PDF 上方的批注工具栏提供预设颜色和取色盘，默认高亮为黄色，文字为紫红色。文字模式下，可选择字号（默认 16 磅），点击 PDF 或拖出文本框即可输入文字，点击空白处或按 **Control+Enter** 保存。单击选中已有批注后可拖动，松手保存位置。双击可编辑，也可以右键编辑或删除。编辑已有文字时也可修改字号。批注工具栏可以撤销上一步。
- 旧版已保存的便签仍可从资料中查看。
- 点击文档栏的 **手写** 或按 **Ctrl+W**，即可用数位板在 PDF 上落笔，也可用鼠标绘制。浏览器支持笔压时，笔画粗细会随压力变化。可在批注工具栏调整颜色和笔宽，抬笔后自动保存，按 **Esc** 退出手写。点击颜色旁的 **橡皮擦** 或按 **Ctrl+E** 切换画笔和橡皮擦，拖动可擦除整笔。浏览器占用快捷键时，可用 **W** 和 **E**。手写笔迹只显示在页面上，不逐笔列入侧栏。可逐笔撤销，也可退出手写后右键删除笔画。导出的 PDF 会保留手写批注。
- 点文档栏右侧的 **左侧全屏** 按钮，让 PDF 填满左栏可用高度并收起翻页和缩放栏。顶部状态栏和右侧问答保持可见。仍可用方向键翻页或按住 Control 拖框提问，再点按钮或按 **Esc** 还原布局。
- 打开的 PDF 会存一份到项目根目录的 **资料**。新增、编辑、删除和撤销批注都会更新副本。下次从阅读器顶部 **资料** 打开，可继续编辑已有批注。同名的不同文件会自动区分。
- `资料/.reader` 保存原始文件和可编辑的批注记录。加密 PDF 的批注也保存在这里，重新打开后可在应用内查看和编辑。可用 `READER_LIBRARY_DIR` 设置资料目录的绝对路径。
- 宽屏下拖动中间分隔条调整宽度，拖动各栏底部手柄分别调整高度。双击手柄恢复该处默认尺寸。

## 打包与开发

- 在根目录运行 `mvn package`，生成 `backend/target/pdf-reader.jar`。Vue 页面和 Python 服务源码都会打进 JAR。用 `java -jar backend/target/pdf-reader.jar` 启动时，Java 会提供 JAR 内的网页，并调用本机 Python 启动模型服务。
- Java 默认从本机路径查找 `python3`（Windows 为 `python`），可以通过 `READER_PYTHON` 指定解释器。`READER_PORT` 可改变网页端口，`READER_OPEN_BROWSER=false` 可关闭自动打开浏览器。
- 在 `frontend/` 运行 `npm ci` 和 `npm run dev` 可用 Vite 热更新。开发端口默认是 5173，API 转发至 Java 服务。若更改 Java 端口，Vite 也使用相同的 `READER_PORT`。
