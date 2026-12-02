// Builds the image-generation request payload for the Motely v0.3 design boards.
import { writeFileSync } from 'node:fs';

const U = {
  setup: 'https://matrix-internal-cn.oss-cn-shanghai.aliyuncs.com/user_file_upload_tmp%2F2026-12-02%2Ffa0873c6-05e7-4f1f-9c0a-fe23888b6c30.png?x-oss-credential=LTAI5tKjcNxbSxktvpFqdYgH%2F20261202%2Fcn-shanghai%2Foss%2Faliyun_v4_request&x-oss-date=20261202T025340Z&x-oss-expires=3600&x-oss-signature=b6957f928dc173919eddb8a0b672d7a5648bbacb9f65e771c27e063e7df570f9&x-oss-signature-version=OSS4-HMAC-SHA256',
  vault: 'https://matrix-internal-cn.oss-cn-shanghai.aliyuncs.com/user_file_upload_tmp%2F2026-12-02%2Fef457d0e-0913-4f41-8707-aa90bcf62204.png?x-oss-credential=LTAI5tKjcNxbSxktvpFqdYgH%2F20261202%2Fcn-shanghai%2Foss%2Faliyun_v4_request&x-oss-date=20261202T025341Z&x-oss-expires=3600&x-oss-signature=1468117514faaaf9e478086b62554a327dae1facff5f01945b80d562a9bd0866&x-oss-signature-version=OSS4-HMAC-SHA256',
  notes: 'https://matrix-internal-cn.oss-cn-shanghai.aliyuncs.com/user_file_upload_tmp%2F2026-12-02%2F48c82107-39de-4010-ac99-216011d3bbf3.png?x-oss-credential=LTAI5tKjcNxbSxktvpFqdYgH%2F20261202%2Fcn-shanghai%2Foss%2Faliyun_v4_request&x-oss-date=20261202T025342Z&x-oss-expires=3600&x-oss-signature=4be16420ed836a8b91ea88579ed269cf2a64d0ec9a3a585a156b104be44a5c88&x-oss-signature-version=OSS4-HMAC-SHA256',
  settings: 'https://matrix-internal-cn.oss-cn-shanghai.aliyuncs.com/user_file_upload_tmp%2F2026-12-02%2Fd8f00eff-0489-457d-a098-f63cd5c29dee.png?x-oss-credential=LTAI5tKjcNxbSxktvpFqdYgH%2F20261202%2Fcn-shanghai%2Foss%2Faliyun_v4_request&x-oss-date=20261202T025343Z&x-oss-expires=3600&x-oss-signature=238b7c0696fafc782851ae81da5a65b8b84a33a3815d90d044eca9c2a587fbb0&x-oss-signature-version=OSS4-HMAC-SHA256',
};

const STYLE = `Visual language to match from the reference pictures: cream #F3EDE2 and paper #FAF6EE surfaces, deep ink #0F0E15 dark screens, accent red #F43D3F used only for focus rings, primary buttons and vault elements; Anton condensed uppercase display headings, Geist UI text, Geist Mono small metadata and code; small mono section labels written like "// 01"; faint 64px square grid background on dark screens; thin red crosshair corner marks on framed cards; hairline separators; square 2px border radius; no gradients, no soft shadows on UI cards, no rounded pill buttons.`;

const COMMON = `A single high-fidelity UI design board for "Motely 微记", a self-hosted single-user notes app. ${STYLE} Render everything as a clean flat screen-design mockup, perfectly legible, with crisp edges and even lighting, as if produced by a professional design tool. All Chinese copy must be sharp and correctly spelled.`;

const r1 = `Picture 1 shows the cream authentication card and its typography, Picture 2 shows the deep-ink panel treatment with red crosshair corner marks, Picture 3 shows the hairline settings list-row layout. Use them only for visual style, not for content.

${COMMON}

One 16:9 canvas containing a 2x2 grid of four app screens, each panel a 16:9 screen mock separated by thin cream gutters, with a small mono caption under each panel.

Panel 1 (top-left), light cream screen. Mono red label "// STEP 01 · BIND", Anton heading "绑定这台设备", one Chinese line "首次在此设备使用，先与服务器建立绑定码。". A bordered white box holding the large mono code "MTLY-7F3K-92QD" with the grey label "绑定码" above it and "5 分钟有效 · 一次性" below. Beside the box a square black-and-white QR code block. Under both a mono line "服务器指纹  SHA256:9f2c…a1e0" and a muted note "指纹在首次连接时锁定，防止中间人攻击". Bottom row: solid red button "生成绑定码" and an outline button "改用恢复码登录".

Panel 2 (top-right), deep ink screen. A centred dark card with red crosshair marks on its corners. Mono red label "// STEP 02 · CONFIRM", Anton cream heading "确认新设备", Chinese line "请核对两台设备显示的绑定码完全一致。". The mono code "MTLY-7F3K-92QD" in cream with a small green check and mono text "与二维码内容一致". Below, a row "iPad Air · Safari · iPadOS 20 · 192.168.1.41 · 刚刚". Bottom buttons: outline "拒绝", solid red "用指纹批准".

Panel 3 (bottom-left), ink terminal screen with faint grid. A large monospace terminal block, cream and muted grey text with red highlights:
  $ motely serve
  [motely] listening on https://motely.home.lan
  [motely] SETUP TOKEN  MTLY-7F3K-92QD-X8VA  (15 min)
  [motely] bind request from 192.168.1.41
  [motely] awaiting approval on a trusted device
and a second smaller block beneath:
  [motely] device bound  iPad Air
  [motely] public key  ed25519:7d3f…c91a
  [motely] pairing code consumed, reuse rejected
Beside it a slim vertical muted mono note "服务器只保存公钥".

Panel 4 (bottom-right), paper screen with settings-style rows. Mono heading "// 03 · 已绑定设备". Two hairline-separated rows, each with a small line icon, a bold name "MacBook Pro" and "iPad Air", a grey meta line "公钥 ed25519:7d3f…c91a · 绑定于 11-30 · 最近使用 刚刚", and a right-aligned grey action "吊销". The current device row has a red left border and the badge "当前设备".`;

const r2 = `Picture 1 shows the cream authentication card style, Picture 2 the deep-ink panel treatment with the red crosshair and the VAULT display heading, Picture 3 the app shell layout with the note list and editor.

${COMMON}

One 16:9 canvas containing a 2x2 grid of four app screens, each panel a 16:9 screen mock separated by thin cream gutters, with a small mono caption under each panel.

Panel 1 (top-left), deep ink screen, very minimal. A small centred card, no password field anywhere. Mono red label "// DEVICE PROOF", Anton cream heading "验证设备", mono lines "challenge  a7f3…21b9" and "设备签名已验证 · ed25519", a thin red progress bar, and muted mono footer "无密码 · 私钥不出设备".

Panel 2 (top-right), cream paper screen. Mono red label "// STEP-UP · 二次认证", Anton heading "输入动态验证码", Chinese line "打开你的验证器 App，输入当前 6 位数字。". Six large square digit boxes in a row, the fourth focused with a red ring, digits "8 4 7 2 3 1". Beside them a red circular countdown ring reading "23s". Mono hint "TOTP · 30 秒窗口". Bottom: solid red button "验证并进入", and a muted link "验证码不可用？用恢复码".

Panel 3 (bottom-left), deep ink screen. A modal card with red crosshair corners: mono label "// SENSITIVE ACTION", Anton heading "再次验证", Chinese line "导出全部笔记需要 5 分钟内的再次验证。". A small grey badge "上次验证 3 分钟前", the same six digit boxes with the red ring on the last box, and mono footer "导出 · 吊销设备 · 重置凭证 都需要这一步".

Panel 4 (bottom-right), paper screen, a compact security card. Mono heading "// AUTO-LOCK", a large cream lock glyph with a red ring, a countdown "锁定剩余 4:12", mono rows "会话绑定 MacBook Pro · 30 天滑动过期", "TOTP 已开启 · 窗口 30 秒", "保险库 9 个条目 · AES-256-GCM", and two outline buttons "立即锁定" and "查看审计日志".`;

const r3 = `Picture 1 shows the app shell and its muted grid and ink panel styling, Picture 2 the hairline section-list layout with mono "// 01" labels.

${COMMON}

One 16:9 landscape canvas holding a single clean technical security-architecture diagram on a cream background, drawn like a precise engineering schematic in the same visual language: hairline rules, small mono labels, red arrows and red outlined nodes, cream-filled nodes, no shadows, no 3D, no glossy rendering. Three horizontal lanes stacked top to bottom, each with a mono lane title on the left and a sequence of boxes connected by thin red arrows.

Lane 1 title "// 01  绑定 · BOOTSTRAP". Boxes left to right: "新设备" (sub-label "生成 ed25519 密钥对") -> "绑定码" (sub-label "MTLY-7F3K-92QD · 5 分钟") -> "已信任设备" (sub-label "扫码 + 指纹批准") -> "服务器" (sub-label "登记公钥 · 绑定码作废"). Small red mono note under the arrow between the last two boxes: "彼此认同".

Lane 2 title "// 02  每次使用 · SIGN IN". Boxes left to right: "设备私钥" (sub-label "签名 challenge") + "TOTP" (sub-label "6 位动态码 · 第二因子") -> "服务器校验" (sub-label "双因子通过") -> "会话" (sub-label "设备绑定 · 30 天"). A red dashed box around the first two boxes labelled "你知道 + 你持有".

Lane 3 title "// 03  保险库解锁 · VAULT". Boxes left to right: "设备密钥" , "备用主密语", "恢复密钥" stacked in one column of three small boxes each with its own line feeding into "Vault Key 256bit" -> "AES-256-GCM" -> a solid ink box "vault_items 密文". A grey note beside it "三种解封方式互不依赖".

Below the three lanes a legend row of four small swatches: a red-outlined cream box labelled "服务器可见", a solid ink box labelled "仅本地可见", a red arrow labelled "校验方向", and a grey dashed box labelled "可离线".

Bottom-left corner a small mono caption block:
  服务器是信任根 · 设备私钥永不离开设备
  恢复码只能恢复登录，解不开保险库`;

const r4 = `Picture 1 shows the light note-list and editor shell, Picture 2 the deep-ink panel treatment, Picture 3 the hairline settings rows with mono "// 01" labels.

${COMMON}

One 16:9 canvas containing a 2x2 grid of four app screens, each panel a 16:9 screen mock separated by thin cream gutters, with a small mono caption under each panel.

Panel 1 (top-left), paper screen. The note editor with a right-hand "版本历史" drawer. The drawer header mono "// HISTORY", and five hairline rows, each showing a time, a kind label "自动保存", a diff count in red and green like "+12 −3", and the newest row marked with a green badge "CURRENT". Bottom of the drawer a full-width outline button "恢复此版本". The editor behind shows a Chinese markdown note with a bold heading and bullet list.

Panel 2 (top-right), deep ink version of the same three-column app shell: cream sidebar on the left with mono item names, a middle list column, and a cream-on-ink editor column. The note body is Chinese prose about 保险库 with inline code chips in muted grey. A small red mono label at the top "// DARK · INK".

Panel 3 (bottom-left), paper screen, a media grid. Mono heading "// 附件 · ASSETS" and a 4x3 grid of photo thumbnails with rounded-square corners; one thumbnail outlined in red with a red badge "已引用 3". Under each thumbnail a tiny mono line of a SHA-256 prefix and a size like "9f2c…a1e0 · 2.4 MB". A grey chip in the corner of the header reading "EXIF 已剥离".

Panel 4 (bottom-right), paper screen showing a PWA install and offline state. A centred card with mono label "// INSTALL", Anton heading "安装为应用", Chinese line "把微记装到桌面，离线也能速记。", a black button "安装 Motely" with a small download icon, a hairline-separated row reading "离线可用 · 上次同步 21:48", and a small green dot labelled "已同步".`;

const r5 = `Picture 1 shows the light three-column app shell, Picture 2 the deep-ink panel treatment and Anton VAULT heading, Picture 3 the hairline settings rows with mono "// 01" labels.

${COMMON}

One 16:9 canvas containing a 2x2 grid of four product mockups, each panel a 16:9 frame separated by thin cream gutters, with a small mono caption under each panel.

Panel 1 (top-left), a macOS desktop app window mock with a real macOS title bar and three traffic-light dots, a thin titlebar label "Motely", inside it the three-column app shell: cream sidebar with the M logo block and mono nav items, middle note list, right editor with a Chinese note. A small red mono tag in the corner "// TAURI 2 · OFFLINE READY".

Panel 2 (top-right), a small floating quick-capture panel centred on a dark blurred desktop background, rounded corners, a red M logo square, a single-line input with placeholder "写点什么…", a row of small notebook chips "收件箱" "工作" "生活", and below in mono "写入收件箱 ⌘↵". A small red mono tag "// 全局速记 · ⌥Space".

Panel 3 (bottom-left), two smartphone mockups side by side on a cream background with red crosshair corner marks. The left phone shows a Chinese note list, the right phone shows a Chinese note editor with a tag chip row and a red "+" floating action button. A red mono tag "// MOBILE · Tauri 2".

Panel 4 (bottom-right), the cream app shell with a top status strip. A hairline bar across the top shows a small amber dot and mono text "离线 · 3 条待同步", beside it a red mono tag "// SYNC". Below, the sidebar, note list and editor, with one note row marked in red as pending sync.`;

const img = (url) => [{ url, mime_type: 'image/png' }];

const requests = [
  { prompt: r1, reference_images: img(U.setup).concat(img(U.vault), img(U.settings)), aspect_ratio: '16:9', area: '4K', output_file: 'motely-01-bind' },
  { prompt: r2, reference_images: img(U.setup).concat(img(U.vault), img(U.notes)), aspect_ratio: '16:9', area: '4K', output_file: 'motely-02-signin' },
  { prompt: r3, reference_images: img(U.notes).concat(img(U.settings)), aspect_ratio: '16:9', area: '4K', output_file: 'motely-03-arch' },
  { prompt: r4, reference_images: img(U.notes).concat(img(U.vault), img(U.settings)), aspect_ratio: '16:9', area: '4K', output_file: 'motely-04-polish' },
  { prompt: r5, reference_images: img(U.notes).concat(img(U.vault), img(U.settings)), aspect_ratio: '16:9', area: '4K', output_file: 'motely-05-clients' },
];

writeFileSync(new URL('./image-request.json', import.meta.url), JSON.stringify({ requests }, null, 2));
console.log('wrote image-request.json with', requests.length, 'requests');
