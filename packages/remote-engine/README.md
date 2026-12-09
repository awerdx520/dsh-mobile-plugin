# dsh-remote-engine

远程电脑的「客户端协议侧」独立包。把插件里与手机无关、启动器侧车可复用的配对、加密传输、选路、本机网页入口、绑定仓库和控制器收在一处，不依赖插件运行时，也不带服务端。

## 安装

不发布到 npm：直接从本仓 `packages/remote-engine` 引用（复制目录，或在启动器仓库里用本地路径依赖）。
唯一运行时依赖是 `ws@8.23.0`（与插件一致）；其余只用 Node 内建模块。要求 Node 18 及以上。

## 用法

```js
const engine = require('dsh-remote-engine');

const store = engine.createRemoteStore({ file: '/path/to/remote-computers.json' });
const controller = engine.createRemoteController({
  store,
  transport: engine,
  name: 'my-launcher',
  tunnels: null, // 隧道候选由启动器自己接，包内不带 Go 助手
});
```

`transport` 传入实现了 `pairComputer` / `openRemoteStream` / `probeRemote` 的对象；直接传本包即可用内置实现。配对成功后返回的绑定里可能带 `directory`（`baseUrl`、`token`、`historyKey`），供本机零安装的启动器查线路；字段不齐时不会带出。

## 边界

包内只有客户端协议与本机入口，**不含**服务端（宿主、运行时、路由表、桌面壳、隧道助手、本地隧道），也不依赖本机 Go 助手。隧道候选通过 `createRemoteRouter` / `createRemoteController` 的 `tunnels` 参数注入。

测试：`cd packages/remote-engine && node --test test/*.test.cjs`，只监听 127.0.0.1。
