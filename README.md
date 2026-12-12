# CHIMERA Studio

基于 [CHIMERA](chimera-vocal-synth/) 物理建模引擎的歌声编辑器，纯静态网页。
用法类似钢琴卷帘加参数曲线的歌声合成软件：画音符、填歌词、画参数曲线，实时试听，导出时合成 WAV。
试听有实时和离线两种渲染模式，用「显示头像」右边的「实时渲染」开关切换，默认打开（实时）。

支持在同一乐句中混唱英语、日语（平假名和片假名）、普通话（汉字和带声调的拼音）和俄语（西里尔字母，可标重音）。

## 环境准备

| 依赖 | 版本 | 用途 |
|---|---|---|
| Rust | 1.85+（edition 2024） | 编译 wasm 引擎 |
| `wasm32-unknown-unknown` | — | Rust 的浏览器目标 |
| Bun | 1.4+ | 安装依赖、跑测试、构建网页 |
| 上游引擎 | 固定 commit | `chimera-vocal-synth/`（git submodule），Cargo 用路径依赖读取 |
| Rust 依赖 | — | 已 vendor 到 `vendor/`，`.cargo/config.toml` 让 Cargo 离线读取 |

Windows 工作区已经放好 Bun（`.tools\bun\bun.exe`）和 `vendor\`；重新克隆时按下面补齐。
这些准备产物都在 `.gitignore` 里（`.tools/`、`vendor/`），不随仓库提交。
上游引擎是 git submodule，跟着本仓库的 commit 走，不用单独准备。

### 一次性配置

1. **Rust 和 wasm 目标**

   ```powershell
   rustup target add wasm32-unknown-unknown
   ```

2. **上游引擎（submodule）**

   CHIMERA 引擎在 `chimera-vocal-synth/`，是一个 git submodule，指向上游的某个固定 commit：

   ```powershell
   git submodule update --init
   ```

   全新克隆可以一步到位：

   ```powershell
   git clone --recurse-submodules https://github.com/HairlessVillager/chimera-studio.git
   ```

   `Cargo.toml` 的路径依赖读这个目录。为什么用 submodule、怎么升到更新的上游，见
   [UPSTREAM.md](UPSTREAM.md)。

3. **Rust 依赖（离线）**

   本工作区已有 `vendor/`，`.cargo/config.toml` 把 crates.io 指过去，所以 cargo 不需要联网。
   如果 `vendor/` 缺失，联网重新生成：

   ```powershell
   Move-Item .cargo\config.toml .cargo\config.toml.off
   cargo vendor --locked vendor
   Move-Item .cargo\config.toml.off .cargo\config.toml
   ```

   `cargo vendor` 会打印一段 source 配置；`.cargo/config.toml` 里已经就是那段。
   `.cargo/` 本身也不在 git 里：没有它时 Cargo 直接联网取依赖，有它才走 `vendor/`。

4. **网页依赖**

   ```powershell
   cd web
   bun install
   ```

   Windows 上如果 `bun` 不在 PATH：

   ```powershell
   $env:PATH = "$PWD\.tools\bun;$env:PATH"
   cd web
   bun install
   ```

   `bun.lock` 已提交；CI 可以用 `bun install --frozen-lockfile`。

Windows 上可以把 1、4 交给脚本：

```powershell
pwsh scripts/setup.ps1
```

它检查 Rust/wasm 目标、上游目录和 `vendor/`，缺 wasm 目标会补上，然后 `bun install`；
上游或 `vendor/` 缺失时给出处理办法。

## 本地开发

Windows（推荐）：

```powershell
pwsh scripts/dev.ps1
```

脚本会把 `.tools\bun` 加进 `PATH`、把 Bun 缓存指到 `.bun-cache`、必要时 `bun install`，
然后在 `web/` 里执行 `bun run dev`。

也可以直接双击仓库根目录的 `start-dev.cmd`：它用 `pwsh`（没装就用 Windows PowerShell）做同样的事，
并在 <http://127.0.0.1:5318/> 能连上之后自动打开浏览器；启动失败时窗口会停住，方便看报错。
开发服务器已经在运行时，双击只打开浏览器，不会再起一个。

任何平台也可以手动：

```sh
cd web
bun run dev
```

`bun run dev` 先执行 `bun run wasm`：

- `cargo build -p studio-wasm --release --target wasm32-unknown-unknown`；
- 把 `studio_wasm.wasm`、`public/data/mandarin.txt.gz` 和引擎、普通话词典及 CMUdict 的许可证复制到 `web/public/gen/`。

然后启动 Vite：<http://127.0.0.1:5318/>。

- 改 `web/src/` 的 TypeScript/CSS、`web/index.html`：Vite 热更新。
- 改 Rust 或上游引擎：重启 `bun run dev`（启动时会重新编译 wasm）。
- 改 `web/public/demo.json`（示例曲，当前是《送别》）等静态文件：刷新页面即可。
- 只做类型检查：`cd web && bun run typecheck`。

## 构建静态文件

```sh
cd web
bun run build
```

三步：

1. `bun run wasm`：编译 wasm 并收集 `web/public/gen/`；
2. `tsc --noEmit`：类型检查；
3. `vite build`：把 `index.html`、`src/`、`public/` 打包进 `web/dist/`。

Windows 也可以：

```powershell
pwsh scripts/build.ps1
```

它和 `bun run build` 一样，最后会检查 `index.html`、`demo.json`、`gen/studio.wasm`、
`gen/mandarin.txt.gz`，并打印 `web/dist` 的文件数和大小。

产物大致是：

```
web/dist/
  index.html
  assets/index-*.js
  assets/index-*.css
  assets/head-*.js
  assets/worker-*.js
  demo.json
  gen/studio.wasm
  gen/mandarin.txt.gz
  gen/CHIMERA-LICENSE.txt
  gen/CMUDICT-LICENSE.txt
  gen/MANDARIN-PINYIN-LICENSE.txt
```

`vite.config.ts` 里 `base: "./"`，路径全是相对的，所以 `dist/` 放在域名根目录或子目录都能用，
不需要服务端。部署时把 **`web/dist/` 里的内容** 上传到任意静态托管即可。

本地预览构建结果：

```sh
cd web
bun run preview
```

或：

```powershell
pwsh scripts/preview.ps1
```

两者都起在 <http://127.0.0.1:5319/>。

部署注意：

- `gen/studio.wasm` 要以 `application/wasm` 返回（常见静态托管默认如此）。MIME 不对时
  `WebAssembly.compileStreaming` 会失败。
- `gen/mandarin.txt.gz` 原样返回即可；如果托管端加了 `Content-Encoding: gzip`，页面也认
  （`src/wasm.ts` 按 gzip 魔数判断，两种都行）。
- `web/dist/` 和 `web/public/gen/` 是构建产物，已加入 `.gitignore`。

## 脚本

| 脚本 | 作用 |
|---|---|
| `scripts/setup.ps1` | Windows 一次性配置：检查 Rust/wasm 目标、拉取上游 submodule、检查 `vendor/`，安装网页依赖 |
| `scripts/dev.ps1` | Windows 开发服务器（等价 `cd web && bun run dev`，端口 5318） |
| `start-dev.cmd` | 双击开发：启动开发服务器，就绪后自动打开浏览器（根目录） |
| `scripts/build.ps1` | Windows 静态构建（等价 `cd web && bun run build`，产物 `web/dist`） |
| `scripts/preview.ps1` | 预览已构建的 `web/dist`（端口 5319） |
| `scripts/env.ps1` | 上面几个脚本共用的环境（Bun、缓存、工具链检查），不单独运行 |
| `scripts/build-wasm.ts` / `.sh` | 只编译 wasm 并收集 `web/public/gen/`；`bun run wasm` 调它 |

PowerShell 若报“无法加载文件 … 未数字签名”，用 `-ExecutionPolicy Bypass -File` 跑任意一个脚本：

```powershell
pwsh -ExecutionPolicy Bypass -File scripts\dev.ps1
```

## 测试

```sh
cargo test --release        # 核心行为测试（studio-core）
cd web
bun test tests              # wasm 端到端：分析、渲染、词典
```

浏览器冒烟测试需要 Chrome/Chromium，并先构建、启动 preview：

```powershell
cd web
bun run build
bun run preview
# 另开一个终端（Windows 示例）：
$env:CHROMIUM = "C:\Program Files\Google\Chrome\Application\chrome.exe"
bun tools/e2e.ts http://127.0.0.1:5319/ e2e.png
```

脚本默认找 `/usr/bin/chromium`，可以用 `CHROMIUM` 指定浏览器路径。它断言了示例曲的音符数和
分句位置，换 `demo.json` 时记得一起改 `web/tools/e2e.ts` 里的数字。

## 怎么用

- **音符**：双击空白处添加四分音符。第二下按住并左右拖动，音符终点吸附到离鼠标最近的网格线，最短为一格。网格固定吸附到 1/4 拍。工具栏可切换 4/4、3/4、2/4、6/8 拍号。拖动音符移动，拖右边缘改长度，拖空白处框选。Delete 删除，↑↓ 移调（Shift 移八度）。
- **歌词**：双击音符输入，回车跳到下一个。按 Ctrl+L 或点击「填词」，从最早选中的音符依次填入歌词，无选中时从头开始。默认按汉字逐字、拼音逐音节、英俄文逐词、日语连续假名分配，也可选择按空格或按字符分割。
  一个音符内的多个音节或日语音拍均分该音符时值。日语用假名输入，可用空格指定音符边界。带数字声调的拼音（如 `hang2`）可以纠正多音字；`-` 表示延长上一个字的元音（拖腔）。
- **乐句**：音符之间留空就是换气，每句独立规划。改动一句只更新这句的试听计划，再次导出时复用其他乐句的音频。
- **渲染模式**：「显示头像」右边的「实时渲染」开关默认打开：开是实时渲染，边播边合成，改动后不用等；
  关是离线渲染，先在后台把整首的每一句合成成 PCM，渲染好再整首播放。开关记在浏览器里，右上角状态文字显示进度。
  离线模式适合听最终效果；两种模式共用按句缓存，切回实时不会丢掉已经渲染好的音频。
- **光标归位**：顶栏左上角的「光标归位」开关默认打开：打开时，暂停后光标回到这次播放开始的位置；
  关闭时停在暂停处，下次从这里继续。开关记在浏览器里，和工程文件无关。
- **参数曲线**：下方选择参数，左键画线，右键（或 Alt）删点。曲线存的是**绝对值**：画在哪个高度就是哪个值，
  不跟默认值/渲染结果走；没画到的地方按顶部设置（音高、器官按引擎规划）。
  蓝线是**不画这条曲线时的默认值**（顶部设置，或引擎规划的音高/器官目标），红线是你画的值。
  下方的音高轨道用音分显示相对当前音符的偏移，0 对应音符音高，在音符范围内绘制时会换算成绝对 MIDI 保存。
- **钢琴卷帘**：偏蓝的白色细线显示实际唱出的音高。切换到「音高」工具后，可以按钢琴键对应的音高绘制红色目标线。
  切换到「歌词」工具后，可以继续编辑音符和歌词。
- **头像**：卷帘右下角是上游的三维头部（发音器官按当前乐句和实时试听的动作移动）。眼睛和头会跟着鼠标
  看，鼠标在窗口里走到哪就看向哪；头像不挡编辑。顶栏的「显示头像」可以关掉它：关掉时不画头像、也不下载
  头像那份代码；这个开关记在浏览器里，和工程文件无关。浏览器没有 WebGL 时头像自动隐藏，开关变灰。
- **嗓音**：女声/童声比例、气压、张力等是全曲的基础值；曲线画到的地方用曲线值，没画到的地方用这些设置。
- **颤音**：引擎规划里自带的颤音（长元音上 35 音分）已经去掉，颤音全靠"颤音幅度"曲线画出来；
  "颤音频率"曲线是绝对 Hz。旧工程里的"颤音"设置会被忽略。
- **保存**：自动保存在浏览器里；"保存/打开"用 JSON 文件；"导出 WAV"导出整首。
- **导入 MIDI**：「文件 → 导入 MIDI」读入 `.mid` 文件。文件有多个轨道时先列出每条轨道的
  音符数和音区，选一条导入；单轨文件直接导入。导入会用这条轨道的音符替换当前工程（可以撤销），
  保留当前的嗓音设置、清空曲线，采用文件里的第一个速度和拍号；歌词先填默认的「啊」，再用「填词」改。

## 参数

| 分组 | 参数 | 作用方式 |
|---|---|---|
| 常规 | 音高（下方轨道显示音分偏移）、气压（cmH₂O）、张力、气声、明亮度、粗糙度 | 曲线是绝对值，每个控制步（64 个样本）精确生效 |
| 颤音 | 颤音幅度（音分，0 = 不颤）、颤音频率（Hz） | 同上，由声门自己的颤音产生。没有内置颤音：不画幅度就不颤 |
| 发音器官 | 开口、唇开合、唇前突、唇展、舌位前后/高低、舌尖前后/高低、卷舌、舌根、鼻音、喉位、会厌、室带 | 直接替换引擎混合后的器官目标；器官仍按自身的惯性运动 |

## 已知限制

- **气压往上加，响度变化不大**：引擎输出端有限幅器（0.75），加压主要让音色更用力。往下减会明显变轻。
- **舌尖曲线只在辅音摆放舌尖的地方生效**（t、d、n、l、s 等）。其他时候舌尖跟着下巴和舌体走，
  调下巴和舌体会把它一起带动。原因见 `UPSTREAM.md`。
- **性别、年龄是全曲一个值**：换体型要重建整个气道，不能在曲中渐变。
- **句与句是两个独立的"嗓子"**：两句挨得很近时，前一句的尾音和后一句的起音会叠在一起。
- **实时试听**（默认开关打开）：按空格，从光标实时合成。编辑后更新乐句规划；导出 WAV 时，后台按点击导出时的工程合成全部乐句。
- **离线试听**（关掉「实时渲染」）：先在后台渲染整首再播放，状态文字显示进度；切回实时不会丢掉已渲染的音频。
- **导入 MIDI**：只取音符、第一个速度和第一个拍号；曲中的速度变化、力度、控制器、通道和歌词都不导入。
- **头像**：卷帘右下角的头像需要 WebGL；浏览器禁用它时头像隐藏，编辑器其余部分照常工作。

## 结构

```
crates/studio-core/   工程模型 → 分句 → 读歌词 → 渲染（Rust，只用上游公开接口）
  src/project.rs        工程格式、分句、每句的渲染请求
  src/lyrics.rs         歌词 → 音节（普通话、英语、日语、俄语）
  src/curves.rs         曲线：绝对值折线，按句裁剪
  src/render.rs         渲染一句：绝对音高/音源设置/器官目标，记录实际轨迹
  tests/behaviour.rs    行为测试，也守着对上游内部行为的依赖
  examples/render.rs    命令行渲染：cargo run --release -p studio-core --example render -- 工程.json 输出.wav
crates/studio-wasm/   给浏览器用的 C ABI（JSON 进出，音频走 f32 缓冲区）
web/                  静态网页（Vite + TypeScript，不用框架）
  src/renderer.ts       一个分析线程 + 最多 4 个渲染线程，按句缓存（离线模式与导出）
  src/editor.ts         钢琴卷帘和参数区
  src/midi.ts           导入 MIDI：读标准 MIDI 文件，列出轨道并取选中轨道的音符
  src/avatar/           卷帘右下角的头像：上游的三维头部，眼睛和头跟着鼠标看
  public/demo.json      示例曲（"示例"按钮和首次打开时加载）
  public/gen/           wasm 和词典，构建产物
  tools/e2e.ts          浏览器冒烟测试
scripts/              构建和开发脚本（见上）
vendor/               vendored Rust 依赖（gitignore）
chimera-vocal-synth/  上游引擎（git submodule，固定 commit，只读）
```

按句缓存之所以可靠：引擎是确定性的，每句从静音开始，所以一句的声音只取决于它的渲染请求。
请求里的曲线只带这句时间范围内的一段折线，曲线在别的地方怎么改都不影响这句的请求。

同步上游的方法见 [UPSTREAM.md](UPSTREAM.md)。
