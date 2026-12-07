# 和上游（chimera-vocal-synth）的关系

上游目录 `chimera-vocal-synth/`（在 `studio/` 里面）**一行不改**。本项目通过路径依赖使用上游的 `chimera` crate，
只调用它的公开接口，并从上游目录复制普通话词典到构建产物里。

## 同步上游的步骤

1. 更新上游目录（`git pull`，或者更新 submodule/subtree）。
2. 在 `studio/` 里依次运行：

   ```sh
   cargo test --release                  # 核心行为测试，包括下面列出的那些依赖
   cd web && bun run build               # 编译 wasm，复制上游词典，构建静态站点
   bun test tests                        # wasm 端到端测试
   bun run preview &  bun tools/e2e.ts   # 浏览器冒烟测试
   ```

3. 全部通过就完成了。编译失败说明上游改了公开接口；测试失败说明上游改了下面列出的某个内部行为。

## 用到的上游公开接口

| 用途 | 接口 |
|---|---|
| 读歌词 | `phonetics::syllables::{read_lyrics, FrontEnd}`、`phonetics::mandarin::{Mandarin, Pinyin, MandarinLexicon, pinyin_syllable, is_han}` |
| 规划 | `phonetics::sing::{plan_song, SongOptions, SungNote}`、`phonetics::{Syllable, PlannedSegment}` |
| 渲染 | `voice::human_voice::{HumanVoice, SourcePatch, oversample_for}`，以及 `HumanVoice` 的公开字段 `bend`、`artic`、`glottis.f0_now`、`glottis.voicing` |
| 器官曲线 | `control::score::{Gesture, GestureScore, Targets, ControlKey}`、`control::articulators::artic_spec`、`anatomy::human::{ArticKey, BodyMix, rest_tip}` |
| 数据 | `public/data/mandarin.txt.gz` 及其许可证 |

## 依赖的上游内部行为（都有测试守着）

这些不是公开约定，上游可能会改。每一条都有对应的测试，改了就会失败，不会悄悄出错。

1. **器官目标的混合公式**（上游 `ArticulatorBank::step`）：演奏者基础姿势的权重是 0.05，
   软腭（velum）用有上限的混合方式。`render.rs` 的 `plan_target` 复制了这个公式，
   器官曲线靠它工作。
   守护测试：`overrides_with_no_offset_follow_the_plan`、`an_articulator_lane_offsets_the_articulator`。
2. **舌尖默认"自由"**（`tip_free = true`）：没有手势摆放舌尖时，它跟着下巴和舌体走。
   所以舌尖曲线只在辅音摆放舌尖的地方生效（`TIP_FROM`）。
   守护测试：同上（舌尖在测试的器官列表里）。
3. **控制步是 64 个输出样本**：音源曲线按 64 样本一块设置，正好落在控制步上。
   上游如果改了这个数，曲线依然有效，只是时间粒度不同。
   守护测试：`the_pitch_lane_bends_the_sung_pitch`、`the_loudness_lane_changes_the_level`。
4. **确定性**：同样的请求渲染出同样的样本，按句缓存依赖这一点。
   守护测试：`equal_requests_render_equal_samples`，以及 web 端的 `a phrase renders, the same every time`。

## 可以向上游提的改进

如果上游给 `HumanVoice` 加一个公开的"器官目标偏移量"（每个控制步加到混合后的目标上，
大约十行代码），第 1、2 条依赖就都不需要了：器官曲线可以精确实现，舌尖在任何地方都能调，
覆盖手势和它的 5 ms 采样也可以去掉。这个改动对上游自身的声音没有影响（默认偏移为 0）。
