# WarmRoute

WarmRoute 是线路简报调度席，用同源合成时刻表比较停驻预取、网络成本和打开收益。页面在打开前预读简报数据，前台打开可使用已经完成并通过校验的同站同版正文。

## Windows 本机

使用 PowerShell、Node.js 22.13 或更新版本和 npm。浏览器测试使用本机 Chrome 或 Edge。所有服务只绑定 IPv4 回环，项目没有第三方依赖。

```powershell
npm.cmd ci --offline
npm.cmd run build
npm.cmd test
npm.cmd run test:browser
npm.cmd start
```

服务默认打开 [http://127.0.0.1:4178/](http://127.0.0.1:4178/)。可用 `$env:PORT='4180'` 改端口。`npm.cmd run build` 验证浏览器模块语法，组成本地可服务的静态发行目录并生成带有内容散列的资源索引。`npm.cmd test` 的原站用例读取该构建。

浏览器测试查找 Windows 常见 Chrome 和 Edge 路径，也可事先设置 `$env:CHROMIUM='C:/Program Files/Google/Chrome/Application/chrome.exe'`。测试使用临时浏览器配置、真实指针输入、Chromium Network 事件、页面 Resource Timing 和原站传输凭据，默认生成 `.browser-result.json`。用 `WARMROUTE_BROWSER_OUTPUT` 可指定结果位置。

## 使用样本

- 选择日班和支线链路。用键盘或鼠标打开青浦码头，再悬停该站直到预取进入保留库。再次打开，核对简报中的使用路径和冷热对照。
- 在山线慢网停驻松岭。看到在途预取后，切换到本地直达并启用模拟后台。旧请求继续按发车时的链路接收。可在在途预取列表中中止它，再核对「已付正文」和「可用额度」。
- 选择青浦码头后点「测量选定站」，获取同版同链路的冷开、预取和复用凭据。此操作会先移出该站原有完成件。使用「核对原站」可查每笔实际写入。「保存本页实验」生成含原始记录和匹配结果的 JSON。

预取额度按当前页读取到的 UTF-8 正文计费。资源时序里的 `transferSize` 含响应协议开销，原站写入量也可能与中止前浏览器读到的字节不同。链路控件配置原站写入节奏，后台控件模拟预取禁发，页面也会响应浏览器的可见性与联机事件。冷热对照以浏览器导航提交和两次动画帧回调为可见时间代理。每页分别维护额度和保留库，刷新会开始一轮新实验。

## 入口

- `origin/server.js` 启动回环站点及简报流和传输凭据接口。
- `station/index.html` 和 `station/main.js` 启动浏览器调度席。
- `station/experiment.js` 连接意图、配额、导航、传输凭据和对照测量。
- `tests/browser.js` 启动服务和 Chromium，复跑真实浏览器场景。
