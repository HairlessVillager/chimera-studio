# 和上游（chimera-vocal-synth）的关系

上游 `chimera-vocal-synth/` 是 **git submodule**，固定在某个 commit 上，**一行不改**。本项目通过路径依赖
使用上游的 `chimera` crate，只调用它的公开接口，并从上游目录复制普通话词典到构建产物里。
网页端另外复用了上游的三维头部绘制模块（见下），它们也是原样 import，不在本仓库里复制一份。

## 为什么是 submodule

上游是本仓库唯一的外部源码依赖，而且依赖它不只依赖公开接口，还依赖几条**内部行为**（见下）。所以"用哪个
上游版本"必须是显式、可复现、可 review 的一件事。

| 方案 | 不采用的原因 |
|---|---|
| crates.io 版本依赖 | **不可行**：crates.io 上的 `chimera` 是同名的另一个项目（AI coding agent 的 Rust SDK），不是这个引擎。上游没有发布到 crates.io |
| 把上游源码复制进本仓库 | 约 30 MB 源码，且丢掉和上游的对应关系；升级只能手工合并 |
| 开发者自己往 `chimera-vocal-synth/` 放一份检出（**改造前就是这样**） | 该目录在 `.gitignore` 里：克隆出来的仓库直接编译不了，而且"用的是哪个上游 commit"没有任何记录 |
| git submodule（**现在**） | 版本钉在父仓库的 gitlink 里，克隆可复现，升级是一次显式的 commit |

## 钉住的是哪个版本

```sh
git submodule status                     # 第一列是 commit
git -C chimera-vocal-synth describe --tags
```

父仓库里的 `chimera-vocal-synth` 不是普通文件，而是一个 **gitlink**（只记录 commit SHA），
所以"用的是哪个上游版本"写在 git 历史里，不靠文档同步。当前固定的是上游 `main` 上的
`f462be2`（`plugin-v0.2.3-7-gf462be2`，crate 版本 0.2.3）。

`.gitmodules` 里设置了 `branch = main`，含义是 `git submodule update --remote` 跟上游 `main` 走；
submodule 本身仍然只在你自己执行这条命令时才动。

`chimera-vocal-synth/crates/chimera` 有它**自己的 workspace**，本仓库 `Cargo.toml` 用
`exclude = ["chimera-vocal-synth"]` 把它挡在外面。**别删这行**：Cargo 会把 workspace 目录里所有路径
依赖自动算成 workspace 成员，一旦成为成员，上游 manifest 里的 `version.workspace = true`、
`edition.workspace = true`、`license.workspace = true` 就会解析成本仓库 `[workspace.package]` 的值
（0.1.0），上游自己的版本号被静默改写，`cargo test` 也会顺带跑上游整套测试。

## 同步上游的步骤

1. 升级 submodule 并看上游改了什么：

   ```sh
   git submodule status chimera-vocal-synth        # 记下旧 commit
   git submodule update --remote chimera-vocal-synth
   git -C chimera-vocal-synth log --oneline <旧commit>..HEAD
   ```

2. 在仓库根目录依次运行：

   ```sh
   cargo test --release                  # 核心行为测试，包括下面列出的那些依赖
   cd web && bun run build               # 编译 wasm，复制上游词典，构建静态站点
   bun test tests                        # wasm 端到端测试
   bun run preview &  bun tools/e2e.ts   # 浏览器冒烟测试
   ```

3. 全部通过后，把新 gitlink 和跟着变的锁文件一起提交：

   ```sh
   git add chimera-vocal-synth Cargo.lock
   git commit -m "Bump upstream CHIMERA to <新commit>"
   ```

第 2 步编译失败说明上游改了公开接口；测试失败说明上游改了下面列出的某个内部行为。

想临时试验上游某个分支（比如帮上游验证一个改动）可以 `cd chimera-vocal-synth && git checkout <branch>`，
但不要把这个 checkout 提交进主仓库：`git status` 会显示 `modified: chimera-vocal-synth (modified content)`。

想用别处的一份检出（比如上游的其它 clone），设置 `CHIMERA_UPSTREAM` 环境变量：
`scripts/build-wasm.ts` 和 `scripts/build-wasm.sh` 都认它。注意那样做就不再钉在提交的版本上，
`Cargo.toml` 的路径依赖也仍然指向 `chimera-vocal-synth/crates/chimera`，只适合临时调试。

## 用到的上游公开接口

| 用途 | 接口 |
|---|---|
| 读歌词 | `phonetics::syllables::{read_lyrics, FrontEnd}`、`phonetics::mandarin::{Mandarin, Pinyin, MandarinLexicon, pinyin_syllable, is_han}` |
| 规划 | `phonetics::sing::{plan_song, SongOptions, SungNote}`、`phonetics::{Syllable, PlannedSegment}` |
| 渲染 | `voice::human_voice::{HumanVoice, SourcePatch, oversample_for}`，以及 `HumanVoice` 的公开字段 `artic`、`glottis.f0_now`、`glottis.voicing` |
| 器官曲线 | `control::score::{Gesture, GestureScore, Targets, ControlKey}`、`control::articulators::artic_spec`、`anatomy::human::{ArticKey, BodyMix, rest_tip}` |
| 数据 | `public/data/mandarin.txt.gz` 及其许可证 |

## 网页端复用的上游模块

钢琴卷帘右下角的头像就是上游的三维头部，直接从 submodule import，不在本仓库里重写：

| 用途 | 模块 |
|---|---|
| 头部几何、发音器官、表情和取景 | `src/ui/render/anatomy3d.ts`，连同 `beams3d.ts`、`profile.ts`、`anatomy.ts`、`expression.ts`、`geom.ts`、`vector.ts`、`colors.ts` |
| 主线程声学模型（发音器官 → 口腔轮廓） | `src/ui/analysis.ts`、`src/wasm/engine.ts`、`src/ui/body.ts`、`src/wasm/types.ts` |
| 手势记录的二进制布局（试听用） | `src/wasm/wire.ts` |

这些是上游的 **UI 内部模块**，不是公开接口。上游改文件、路径或导出名时，`tsc`/`bun run build`
会先失败，浏览器 e2e 再检查头像确实画出来、位于卷帘右下角、并跟着鼠标转，所以不会悄悄画错。

`vite.config.ts` 只补两件上游没有的东西：把 `three` 指到 `web/node_modules`，以及把上游
`src/wasm/chimera.ts` 对引擎的 import 换成 `web/src/avatar/engine.ts`。Studio 的 wasm 里本来就有
同一个引擎的 `chimera_call`，所以头像用的是渲染器已经编译过的模块，不会为它再下载一份 wasm；
`startHeadEngine` 必须在 import 上游模块之前调用（`engine.ts` 在加载时读引擎的目录表）。

头像还借用了 `Anatomy3D` 的私有 `gaze` 字段（`web/src/avatar/head.ts` 给它包了一层 `update`），
让眼睛看向鼠标，而不只是看向摄像机。这个字段改名不会让 typecheck 失败，所以浏览器 e2e 会检查
`#head-canvas` 的 `data-gaze`，并对“看向鼠标”的画面变化做断言。

取景也不是照搬上游：`poses()` 的 home 视角是**俯视**（在头中部上方 11.5°），摆在卷帘角落里像在
从上面看头像。`head.ts` 的 `aim()` 把相机降到眼睛高度（`profile.ts` 的 `eyeC`，模板 15.4 cm，即
`head.ts` 的 `EYE`），仍对准头+颈的中点，所以头和脖子还占满那一格，只是平视了。这个 15.4 是上游
的解剖常数，上游挪了眼睛不会让 typecheck 失败，只会让这一格稍微偏一点。

## 依赖的上游内部行为（都有测试守着）

这些不是公开约定，上游可能会改。每一条都有对应的测试，改了就会失败，不会悄悄出错。

1. **器官目标的混合公式**（上游 `ArticulatorBank::step`）：演奏者基础姿势的权重是 0.05，
   软腭（velum）用有上限的混合方式。`render.rs` 的 `plan_target` 复制了这个公式，
   器官曲线靠它工作。
   守护测试：`an_articulator_lane_sets_an_absolute_target`。
2. **舌尖默认"自由"**（`tip_free = true`）：没有手势摆放舌尖时，它跟着下巴和舌体走。
   所以舌尖曲线只在辅音摆放舌尖的地方生效（`TIP_FROM`）。
   守护测试：`an_articulator_lane_sets_an_absolute_target`（只测下巴；舌尖的 gating 没有单独测试）。
3. **控制步是 64 个输出样本**：音源曲线按 64 样本一块设置，正好落在控制步上。
   上游如果改了这个数，曲线依然有效，只是时间粒度不同。
   守护测试：`the_pitch_lane_sets_an_absolute_pitch`、`the_pressure_lane_changes_the_level`。
4. **确定性**：同样的请求渲染出同样的样本，按句缓存依赖这一点。
   守护测试：`equal_requests_render_equal_samples`，以及 web 端的 `a phrase renders, the same every time`。

## 可以向上游提的改进

如果上游给 `HumanVoice` 加一个公开的"器官目标"设置（每个控制步直接设混合后的目标，
大约十行代码），第 1、2 条依赖就都不需要了：器官曲线可以精确实现，舌尖在任何地方都能调，
覆盖手势和它的 5 ms 采样也可以去掉。这个改动对上游自身的声音没有影响（不设时用规划的值）。
