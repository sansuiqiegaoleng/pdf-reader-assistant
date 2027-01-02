export async function readAnswer(response, onText) {
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "未能连接模型，请重试。");
  }
  if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
    throw new Error("模型返回了无法读取的内容，请重试。");
  }
  const stream = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let output = "";
  let ended = false;
  let incomplete = false;

  function handleEvent(block) {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart()).join("\n");
    if (!data || ended) return;
    if (data === "[DONE]") {
      ended = true;
      return;
    }
    const event = JSON.parse(data);
    const type = event.type || block.match(/^event:\s*([^\r\n]+)/m)?.[1].trim();
    switch (type) {
      case "response.output_text.delta":
        if (typeof event.delta === "string" && event.delta) {
          output += event.delta;
          onText(output);
        }
        break;
      case "response.output_text.done":
        if (!output && event.text) {
          output = event.text;
          onText(output);
        }
        break;
      case "response.completed":
      case "response.incomplete":
        ended = true;
        incomplete = type === "response.incomplete";
        if (!output.trim()) {
          output = (event.response?.output ?? []).filter((item) => item.type === "message")
            .flatMap((item) => item.content ?? []).filter((part) => part.type === "output_text")
            .map((part) => part.text).join("\n");
        }
        break;
      case "response.failed":
      case "error":
        throw new Error("DeepSeek 未能完成回答，请重试。");
    }
  }

  try {
    while (!ended) {
      const { done, value } = await stream.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop();
      for (const block of blocks) handleEvent(block);
      if (done) {
        if (buffer.trim()) handleEvent(buffer);
        break;
      }
    }
    if (!ended) throw new Error("模型连接提前断开，请重试。");
    if (!output.trim()) throw new Error("模型未返回文字，请重试或换一个选区。");
    return { output, incomplete };
  } finally {
    await stream.cancel().catch(() => {});
  }
}
