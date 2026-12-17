# Prompt Studio 的 TurnGuard

TurnGuard 用两步处理语音打断。先根据重叠音频和非语音检测判断是否该暂停播报。收到最终转写后，再判断用户是在接话还是要打断。只有同一句播报仍有效、时间未超限且判断足够确定时，才恢复原来的音频。

这里包含独立推理服务、可选的 LiveKit 适配器和命令行。Prompt Studio 的文字聊天不会启动语音进程。源码版本和模型归属见 [NOTICE.md](NOTICE.md)。

## 启动和试用

在项目根目录使用 Docker 和 uv。第一次构建会联网下载固定版本的模型及 CPU 推理依赖，需要数 GB 空间。服务运行时使用镜像内的模型。已有兼容服务时，可直接配置服务地址和令牌，跳过构建和启动。

在同一个终端执行以下命令，另开终端时也要设置相同的环境变量。

```sh
export CDM_TURNGUARD_SERVICE_TOKEN="$(openssl rand -hex 32)"
export CDM_TURNGUARD_URL=http://127.0.0.1:8090
npm run turnguard:build
npm run turnguard:serve &
npm run --silent turnguard -- ready
```

等模型预热完成后，ready 会返回 READY。该检查验证版本与健康状态，只有推理请求会验证令牌。请仅向可信服务发送音频和文本。命令行从标准输入读入数据。

```sh
printf '%s' '{"assistant_text":"请打开设置菜单。","user_text":"嗯。"}' | npm run --silent turnguard -- semantic
npm run --silent turnguard -- acoustic < sample.pcm
```

音频格式为 16 kHz 单声道、有符号 16 位小端裸 PCM，长度为整数毫秒，范围 1 到 3000 毫秒。单次打分只返回模型结果。是否暂停和恢复由语音会话结合前后文决定。

## 接入已有 LiveKit 会话

将本目录加入 Python 模块搜索路径，使用 Python 3.12 和 requirements-livekit.txt。SDK 适配依赖 1.6.8 版源码校验。服务和客户端保留原有 CDM_TURNGUARD 环境变量，以便复用已有服务。

1. 为流水线会话准备流式且带时间对齐的 STT、VAD、自动轮次检测和可暂停的音频输出。开启允许打断与误打断恢复。
2. 调用 `await prompt_turnguard.turnguard.prepare_turnguard(request, emit)`。请求需有 `mode="pipeline"`、`interruption_mode="turnguard"`、`allow_interrupt=True`。emit 接收事件名和详情。返回 None 时使用原生 VAD。
3. 在会话启动前调用 `runtime.attach(session)`，启动后调用 `runtime.validate_started()` 检查音频能力。能力不符时关闭该会话并用 VAD 重建。
4. 用 `runtime.observe_stt(events)` 包装原始 STT 事件流，将播报文字按段传给 `runtime.remember_text(speech_handle, chunk)`。宿主可通过 `force_interrupt_text` 和 `contextual_backchannel_kind` 提供明确停止与上下文应答的业务规则。
5. 会话结束或启动失败时在 finally 中执行 `await runtime.close()`。每个会话拥有独立的适配器。

## 验证

`npm run turnguard:test` 测试源码校验、服务鉴权、并发、超时、SDK 适配和恢复逻辑，无需下载权重。测试使用受控的打分结果。要检查真实模型，请使用构建好的服务执行上面的两条推理命令。

`turnguard_load_test.py` 支持传入 --url 测量真实服务，或用 --synthetic 单独检查队列和调度。两种模式都使用合成输入，不能据此评估真实通话效果。
