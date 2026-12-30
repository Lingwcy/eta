---
title: "工具接口与调试功能"
section: "Browser Use"
order: 6
description: "browser 工具的参数和错误设计、Code mode 用法，以及网络、设备模拟、页面检查和性能分析功能。"
---

## 一个 browser 工具

浏览器功能由一个 `browser` 工具提供，用 `action` 区分 33 种操作：

| 类别         | 操作                                                                                                                    |
| :----------- | :---------------------------------------------------------------------------------------------------------------------- |
| 标签页和导航 | `open`、`navigate`、`back`、`forward`、`reload`、`stop`、`tabs`、`show`、`close`                                        |
| 读取和等待   | `observe`、`wait`                                                                                                       |
| 页面操作     | `click`、`hover`、`drag`、`fill`、`fill_form`、`type`、`press`、`select`、`check`、`scroll`、`upload`、`drop`、`dialog` |
| 脚本和网络   | `evaluate`、`logs`、`network`、`mock`                                                                                   |
| 模拟和分析   | `emulate`、`audit`、`record`、`files`、`analyze`                                                                        |

这些操作共用标签页、截图、权限和错误格式，放在一起可以少写重复的定义。代价是参数较多，仅靠 JSON Schema 不容易表达哪些字段适用于哪种操作，所以 Eta 在执行前还会检查字段组合。

浏览器操作依次执行，任务中断后也不会自动重放。

## 参数兼容

不同模型会沿用其他浏览器工具的参数名。含义明确时，Eta 会在检查前转换：

| 模型传入                   | 转换后                      |
| :------------------------- | :-------------------------- |
| `value: "hello"`           | `text: "hello"`             |
| `key: "Cmd+A"`             | `keys: ["Cmd", "A"]`        |
| `fullPage: true`           | `screenshot: "page"`        |
| `ref: "[e12]"`             | `ref: "e12"`                |
| `open(url: "file:///...")` | `open(file: "file:///...")` |

对于多余的字段，读取类操作会忽略并在结果中说明，其他操作则直接拒绝。这样可以避免模型以为某个参数已经生效。

## 错误信息

错误中包含错误码、说明、`applied` 和建议的下一步：

```json
{
  "ok": false,
  "error": {
    "code": "target_obscured",
    "message": "元素 e12 被 div#cover “Overlay” 遮挡，没有发送操作"
  },
  "applied": "no",
  "recovery": "Nothing was sent. Close or scroll away what covers the element, then observe again."
}
```

建议按错误类型给出。例如本机地址无法打开时，会提醒模型命令启动的服务可能已经随命令结束；用户停止操作时，会要求模型等待新的指令，不要换其他方式继续操作浏览器。

## 在 Code mode 中使用

Standard 模式下，模型每次直接调用一个操作。Code mode 下，模型可以在一段 JavaScript 中连续调用，适合步骤已经确定的情况。

第一次打开页面时还不知道元素编号，所以先读取：

```js
const r = await tools.browser({ action: "open", file: "index.html" });
if (!r.ok) {
  text(r);
  return;
}
text({ snapshot: r.snapshot, problems: r.problems });
```

模型看到快照后，再用其中的编号填写并提交：

```js
const filled = await tools.browser({
  action: "fill_form",
  fields: [
    { ref: "e1", text: "alice@example.com" },
    { ref: "e2", text: "test-password" },
  ],
});
if (!filled.ok || filled.verification?.status !== "satisfied") {
  text(filled);
  return;
}

const r = await tools.browser({ action: "click", ref: "e4", screenshot: true });
if (!r.ok) {
  text(r);
  return;
}
text({
  snapshot: r.snapshot,
  problems: r.problems,
  applied: r.applied,
  dialog: r.dialog,
  blocked: r.blocked,
  unreadable: r.unreadable,
});
if (r.image) image(r.image);
```

图片通过 `image()` 返回，不要把 base64 数据作为文字输出。如果上一步的快照没有输出过，应使用 `snapshot`，不要只输出 `update` 中的变化。

## 控制台和网络

读取或操作页面后，结果中的 `problems` 会列出上次读取之后新出现的控制台警告、错误、未捕获异常和失败请求。这里最多显示最近 5 条，完整内容用 `logs` 查看，每个页面保留最近 200 条。

`network` 列出最近 300 个请求，也可以查看单个请求的请求头、响应头、请求体和响应体。文本内容最多返回 20,000 个字符。请求从 agent 连接标签页后开始记录，需要查看页面加载时的请求，可以刷新页面。

`mock` 可以为匹配的请求指定响应，用来检查错误或空数据时的界面：

```json
{
  "action": "mock",
  "pattern": "*/api/orders*",
  "status": 500,
  "body": "{\"error\":\"upstream timeout\"}"
}
```

它也会处理跨域请求需要的响应头和预检请求。因此 mock 下请求成功，不能说明真实服务的跨域配置正确。

## 设备和网络模拟

`emulate` 支持以下设置：

- iPhone、Android 和 iPad 预设，或自定义宽高。
- 浅色、深色和减少动态效果。
- 离线、慢速 3G 和快速 3G。
- CPU 降速，最高 20 倍。

设备预设会修改视口、触摸输入和 User-Agent，但页面仍由 Chromium 渲染，不能代替真实设备测试，特别是 Safari 的兼容性。

模拟的设置和响应会保留到手动重置或任务结束。

## 页面检查

`audit` 在当前页面中运行一组检查：

- 无障碍：图片替代文字、控件名称、表单标签、标题层级和文字对比度等。
- 移动端：视口设置、点击区域大小和横向溢出。
- SEO 和其他常见问题：标题、描述、`noindex`、损坏的图片和混合内容等。

它还会返回 FCP、LCP、CLS 和加载时间等指标。这些数据只反映当前这次加载。检查也不完整，例如渐变或图片背景上的文字不会计算对比度，没有发现问题不代表页面符合无障碍标准。

## 性能分析

`record` 可以录制性能追踪、CPU 采样或内存快照，文件保存在会话的临时目录中。前两种最长录制 30 秒，内存快照上限约为 150 MB。

这些文件通常很大，不适合直接交给模型，所以由 `analyze` 提取摘要：

- 性能追踪：长任务数量、阻塞时间和耗时较多的事件。
- CPU 采样：按自身耗时排序的函数及其位置。
- 内存快照：各类对象的数量和大小，某个对象的引用关系，或两份快照之间的变化。

内存增长不一定是泄漏，这些结果只能作为排查线索。分析部分移植自 [OpenCode](https://github.com/anomalyco/opencode) 的实现，源文件中保留了 MIT 许可声明。
