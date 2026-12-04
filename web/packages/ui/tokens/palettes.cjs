// 配色方案（palette）—— 成套的 surface / border 取值，用户在偏好里选一套。
//
// ══════════════════════════════════════════════════════════════════════════════
// ── 为什么是「成套」而不是十个取色器 ──────────────────────────────────────
// 色值之间有**依赖关系**，散着让人手调必然破坏：
//
//   · `border` 要比它衬的 surface 深一档，否则看不见
//   · `foreground` 与 `background` 要 ≥ 4.5:1（WCAG AA）
//   · `card` 必须比 `surface-page` 亮 —— 这是「浮起」模型，暗色下**倒挂过**
//     （见 colors.js 暗色段注释）
//
// 见过的反面样例：某后台模板给了十个色槽，它自己的默认值就是
// 「侧边栏背景 #f5f7fa + 侧边栏字体 #d5dee7」—— 对比度约 1.4:1，远低于 AA。
// 能配出这种组合还当默认值发出来，说明它对色值关系没有任何约束。
//
// 成套供选之后，每一套的内部关系由这份表保证，用户选不出坏组合。
//
// ── 与 colors.js 的分工 ───────────────────────────────────────────────────
// `colors.js` 是**默认档**的真源（= `:root` / `.dark` 里烤进 CSS 的那份）。
// 本文件只放**偏离默认的那些键**，运行时按 `theme.palette` 覆盖上去。
// 默认档在这里是 `null` —— 什么都不覆盖，于是与不装这个功能逐像素相同。
//
// ── 值从哪来 ──────────────────────────────────────────────────────────────
// 一律引 `N` 灰阶表，不写字面值 —— 两处各写一遍迟早对不上。表里没有的档位才写
// oklch 字面量（值是 OKLCH，见 colors.js 文件头 freeland#214）。

const { N } = require('./colors.cjs')

/**
 * 极简：层次靠**圆角 + 间隙**，不靠边框，也不靠底色差。
 *
 * 底色差只留一档可辨的量（浅色 96.1% vs 100% ≈ 10/255）—— 再淡就真的看不见了，
 * 而低质显示器 / 强光 / `colorWeak` 滤镜都会把它进一步吃掉，所以它**不是**唯一
 * 的层次手段，只是"有一点点"。
 *
 * 暗色那档差拉得更大（3.9% → 9.1%，约 5%）：同样的明度差在暗端更难分辨，
 * 镜像浅色的数值会糊成一片。
 */
/**
 * slate 冷调的浅灰。**这是极简与默认档在色调上的唯一分歧**。
 *
 * 全站基调是纯 neutral（色度 0，见 colors.js —— 跟 shadcn base-nova 官方）。
 * 极简这一档刻意偏冷：整屏几乎全白时，纯灰的浅底读起来发闷、像屏幕脏了；
 * 带一点点冷色度（0.007）的灰在白板旁边是"干净"的，这也是 shadcn 官方
 * slate 系模板的取法（`oklch(0.968 0.007 247.896)`，逐字取自那份 theme）。
 *
 * ⚠️ **只在这一档偏冷**。默认档一个字节不变 —— 色调是配色方案的一部分，
 * 正是 palette 机制存在的理由（不然只能全站二选一）。
 */
const SLATE_96 = 'oklch(0.968 0.007 247.9)' // 浅灰底：画布、轨道、hover
const SLATE_93 = 'oklch(0.929 0.013 255.5)' // 边框档：比上面深一档

const minimal = {
  light: {
    // 画布（板外面那圈）+ 侧栏坐的底。极简下**只有这一层是灰的**。
    '--surface-canvas': SLATE_96,
    // 外壳板：顶栏 + 内容区合成的那一块，纯白。
    '--surface-shell': N[100],
    // 内容区底**跟着板走** —— 内容就长在板上，再铺一层灰就是「板里又一块板」。
    // 页面代码写的是 `bg-surface-page`，一行不用改。
    '--surface-page': N[100],
    // 筛选工具栏跟着板走，不再是浅灰的一层 —— 极简下工具栏不是"另一块表面"，
    // 它就长在板上。
    '--surface-toolbar': N[100],
    '--surface-section': 'oklch(0.985 0.003 247.9)',
    // ── 冷调那一族 ────────────────────────────────────────────────────────
    // `muted` / `accent` 是同值的一对（shadcn 约定），页签轨道、hover 底、
    // 禁用底都读它们。不一起换的话，白板上会出现"画布偏冷、轨道纯灰"的两种灰。
    '--muted': SLATE_96,
    '--accent': SLATE_96,
    // 边框跟着偏冷一档，否则纯灰的线压在冷灰底上会显脏
    '--border': SLATE_93,
    '--input': SLATE_93,
    // 顶栏用的是 `bg-sidebar`（默认 0.985，略灰于白）。极简下顶栏就长在板上，
    // 差那一档会显出一条"顶栏比内容脏一点"的色带 —— 拉平到白。
    // **靠 token 解决，组件零改动**：top-nav / GroupRail 都不用知道有极简这回事。
    '--sidebar': N[100],
    // 侧栏在极简下是**透明**的（坐在画布上），所以 hover 底色要和**画布**拉开，
    // 不是和白拉开。
    //
    // ⚠️ 这里踩过一次：初版与画布同值，hover 时颜色纹丝不动。现在侧栏 hover 用的是
    // 与轨道同一档的冷灰 —— 侧栏是透明的（透出画布），画布也是这个值，所以**改用
    // `sidebar-accent` 之外的手段**：见 collapsible-sidebar，hover 走 `bg-accent`
    // 并由本档的 `--accent` 提供对比。
    '--sidebar-accent': SLATE_96,
    '--sidebar-border': SLATE_93,
  },
  dark: {
    '--surface-canvas': N[4],
    '--surface-shell': N[9],
    '--surface-page': N[9],
    '--surface-toolbar': N[9],
    // 介于 page(0.145) 与 shell(0.205) 之间，比默认档的暗色 section 更贴近板。
    '--surface-section': 'oklch(0.18 0 0)',
  },
}

/**
 * 全部配色方案。`default` 是 `null` —— **不覆盖任何变量**。
 *
 * 加一套只往这里加一行，机制不动。
 */
/**
 * 极简·纯白：画布、侧栏、板三层**全白**，层次全交给板那一圈浅阴影
 *（板容器本来就带 `shadow-sm`，冷灰档下靠底色差、阴影几乎看不见；全白之后它就是全部）。
 *
 * 取法照 shadcn-admin（`--sidebar: var(--background)`、画布 = `bg-sidebar` = 白）：
 * 除了这两个变量，其余与冷灰档逐字相同 —— muted / accent / border 那几档本来就是
 * 从同一份 slate 主题取的。暗色不另配：shadcn-admin 的暗色是深蓝调，与本站中性灰
 * 暗色不是一路；纯白只是浅色下的形态，暗色沿用冷灰档。
 */
const minimalWhite = {
  light: {
    ...minimal.light,
    '--surface-canvas': N[100],
    '--sidebar': N[100],
  },
  dark: minimal.dark,
}

/**
 * 极简·暖石：画布与侧栏换成带一点点暖的米灰，板仍是白 —— 黑字 + 暖白底的"纸感"。
 *
 * 三档里唯一的暖调：冷灰偏冷、纯白无调，暖石正好补上另一端。值逐字取自 shadcn 官方
 * stone 主题（与前两档取 slate 的做法一致）：stone-100 / stone-200 / stone-50；
 * 暗色用 stone-900 画布 + stone-800 板，是三档里唯一自带成套暗色的，不借冷灰的。
 */

/**
 * 极简·渐变：画布从左上的浅灰绿渐到右下的冷灰，板仍是纯白浮在上面 —— 侧栏与顶栏区域
 * 因此有了「质感」（LF 2026-09-11 给的参考图，一张浅灰绿到浅灰的极浅渐变）。
 *
 * 渐变只出现在**画布**这一层（`--surface-canvas-image`，app-shell 的外壳元素读它），
 * 页面与组件仍禁止渐变（PATTERNS 禁令清单）—— 和极简档「只在这一档偏冷」是同一种口子：
 * 色调是配色方案的一部分，不是页面能自己决定的东西。
 *
 * 两端明度都压在 94% 以上：侧栏文字（foreground 14.5%）压在最深的一端仍 ≥ 4.5:1；
 * 再深就不达标。暗色端镜像取 16%–21%，同样保住对比。`--surface-canvas` 仍给一个纯色，
 * 是 `background-image` 铺不满 / 打印 / 不支持时的底。
 */
const minimalGradient = {
  light: {
    ...minimal.light,
    '--surface-canvas': 'oklch(0.93 0.01 202)',
    // ── 一条连续渐变铺满整个画布，侧栏保持全透明 ───────────────────────────
    // 曾经给侧栏单独罩过一层半透明白（想做「磨砂板」的感觉），结果侧栏右边缘出现一条
    // **竖直硬边**：罩子到侧栏就停了，而侧栏与白板之间那道缝露的是没罩过的原始渐变，
    // 「罩过的浅」拼「没罩的深」就是一条线（LF 2026-09-11 截图）。参考图没有这个问题，
    // 因为它整片背景就是一条连续渐变、侧栏本身透明 —— 所以亮部做进渐变里，不另铺一层。
    //
    // 停点是从 LF 给的参考图上**逐像素采样**来的（2026-09-11 第三轮：「做得和截图一模一样」）：
    // 纵向采 41 个点、每点取左右两列均值避开选中条，再把 hex 换成 OKLCH。
    // 形状是「顶部淡青 → 20% 处最深 → 一路提亮到底部近白中性灰」，**纯纵向**，
    // 参考图的三列采样逐点相同，没有横向分量，也没有额外的高光层。
    '--surface-canvas-image':
      'linear-gradient(180deg, oklch(0.932 0.006 197) 0%, oklch(0.906 0.014 202.4) 20%, ' +
      'oklch(0.909 0.014 202.4) 32%, oklch(0.929 0.012 209.8) 46%, oklch(0.952 0.006 211) 60%, ' +
      'oklch(0.966 0.005 183) 72%, oklch(0.969 0.001 197.1) 82%, oklch(0.964 0.001 106.4) 100%)',
  },
  dark: {
    ...minimal.dark,
    '--surface-canvas': 'oklch(0.2 0.014 202)',
    // 暗色按同一形状镜像：顶部略亮带青、20% 处最「有色」、往下退成中性深灰。
    // 明度不是浅色档的算术镜像 —— 暗端同样的差值更难分辨，整体压在 16.5%–23%。
    '--surface-canvas-image':
      'linear-gradient(180deg, oklch(0.232 0.018 202) 0%, oklch(0.205 0.022 202.4) 20%, ' +
      'oklch(0.208 0.022 202.4) 32%, oklch(0.196 0.016 209.8) 46%, oklch(0.182 0.009 211) 60%, ' +
      'oklch(0.172 0.005 183) 72%, oklch(0.168 0.002 197.1) 82%, oklch(0.165 0.001 106.4) 100%)',
  },
}

/**
 * 极简·主题渐变：和上面的「渐变」同一条构造，只是**色相跟着用户选的主色走**。
 *
 * 色相与色度不写死，走两个变量：`--canvas-h`（主色的 OKLCH 色相）与 `--canvas-c`
 * （0 或 1 的开关，默认主题是中性黑、色度为 0，这时整条渐变退成灰）。两者由
 * `buildDomContract` 从已解析的主色算出来写在 `<html>` 上 —— 首屏脚本把那个函数
 * 整个内联，所以刷新时不会先画一帧别的色（freeland#353）。
 *
 * 三个停点在主色色相基础上 +18 / +38 度：同一族里的邻近色比同一个色相的深浅变化更像
 * 「光」而不是「渐变滤镜」。明度区间与固定档一致，对比度同样保住。
 */
const minimalPrimary = {
  light: {
    ...minimal.light,
    '--surface-canvas': 'oklch(0.93 calc(0.01 * var(--canvas-c, 1)) var(--canvas-h, 202))',
    '--surface-canvas-image': 'linear-gradient(180deg, ' +
      'oklch(0.932 calc(0.006 * var(--canvas-c, 1)) var(--canvas-h, 202)) 0%, oklch(0.906 calc(0.014 * var(--canvas-c, 1)) var(--canvas-h, 202)) 20%, oklch(0.909 calc(0.014 * var(--canvas-c, 1)) var(--canvas-h, 202)) 32%, oklch(0.929 calc(0.012 * var(--canvas-c, 1)) var(--canvas-h, 202)) 46%, oklch(0.952 calc(0.006 * var(--canvas-c, 1)) var(--canvas-h, 202)) 60%, oklch(0.966 calc(0.005 * var(--canvas-c, 1)) var(--canvas-h, 202)) 72%, oklch(0.969 calc(0.001 * var(--canvas-c, 1)) var(--canvas-h, 202)) 82%, oklch(0.964 calc(0.001 * var(--canvas-c, 1)) var(--canvas-h, 202)) 100%)',
  },
  dark: {
    ...minimal.dark,
    '--surface-canvas': 'oklch(0.2 calc(0.014 * var(--canvas-c, 1)) var(--canvas-h, 202))',
    '--surface-canvas-image': 'linear-gradient(180deg, ' +
      'oklch(0.232 calc(0.018 * var(--canvas-c, 1)) var(--canvas-h, 202)) 0%, oklch(0.205 calc(0.022 * var(--canvas-c, 1)) var(--canvas-h, 202)) 20%, oklch(0.208 calc(0.022 * var(--canvas-c, 1)) var(--canvas-h, 202)) 32%, oklch(0.196 calc(0.016 * var(--canvas-c, 1)) var(--canvas-h, 202)) 46%, oklch(0.182 calc(0.009 * var(--canvas-c, 1)) var(--canvas-h, 202)) 60%, oklch(0.172 calc(0.005 * var(--canvas-c, 1)) var(--canvas-h, 202)) 72%, oklch(0.168 calc(0.002 * var(--canvas-c, 1)) var(--canvas-h, 202)) 82%, oklch(0.165 calc(0.001 * var(--canvas-c, 1)) var(--canvas-h, 202)) 100%)',
  },
}

const PALETTES = {
  default: null,
  minimal,
  'minimal-white': minimalWhite,
  'minimal-gradient': minimalGradient,
  'minimal-primary': minimalPrimary,
}

/**
 * 所有配色方案**可能**覆盖到的变量名（各档键的并集）。
 *
 * 切回默认档时要拿它把这些变量**逐个移除**，而不是"什么都不写" ——
 * 后者只是不再覆盖，上一档已经写进 `<html>` 内联 style 的值会赖着不走：
 * 切到极简把 `--surface-page` 设成白，切回混合导航它**还是白的**
 * （LF 用 DevTools 抓到）。
 *
 * `--primary` 那一族一直是对的，因为它显式写 `null` 触发移除分支；
 * palette 初版漏了这一步。
 */
const PALETTE_VARS = [
  ...new Set(
    Object.values(PALETTES)
      .filter(Boolean)
      .flatMap((p) => [...Object.keys(p.light), ...Object.keys(p.dark)])
  ),
]

module.exports = { PALETTES, PALETTE_VARS }
