export const REPO_SLUG = 'wangbingnan136/agy-max';
export const REPO_URL = `https://github.com/${REPO_SLUG}`;
export const RELEASES_URL = `${REPO_URL}/releases`;
export const ISSUES_URL = `${REPO_URL}/issues`;
export const INSTALL_GUIDE_URL = `${REPO_URL}/blob/main/docs/INSTALL_AGENT.md`;
export const PRISM_DOC_URL = `${REPO_URL}/blob/main/docs/PRISM_COMPATIBILITY.md`;
export const NOTICE_URL = `${REPO_URL}/blob/main/lib/vendor/NOTICE.txt`;
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;

export const SCREENSHOT_ASSETS = [
  { id: 'hero', file: 'hero-workspace.png' },
  { id: 'composer', file: 'card-composer.png' },
  { id: 'overview', file: 'card-overview-panel.png' },
  { id: 'dash-light', file: 'card-dashboard-light.png' },
  { id: 'dash-dark', file: 'card-dashboard-dark.png' },
  { id: 'requests', file: 'card-requests.png' },
  { id: 'accounts', file: 'card-accounts.png' },
  { id: 'settings', file: 'card-settings.png' },
  { id: 'proxy', file: 'card-proxy.png' }
];

export const SITE_CONTENT = {
  zh: {
    lang: 'zh-CN',
    title: 'Antigravity Max — Antigravity 2.0 满血原生全能工作台',
    description:
      'Antigravity 2.0 满血原生全能工作台增强插件：1 个核心 + 9 个模块，默认内置 agy-fast 加速引擎、原生辅助侧栏文件结构与原地编辑、1:1 Codex PowerSlider、AI 思考翻译与意图预测、双环额度水波浮窗与本地 53 周用量看板；顶栏 SSH 标签和内存优化默认安装，Prism 光学主题、多账号切换和免 TUN 代理按需安装。',
    brand: 'Antigravity Max',
    altLangLabel: 'EN',
    altLangHref: '../',
    nav: [
      { label: '实拍预览', href: '#screenshots' },
      { label: '核心能力', href: '#capabilities' },
      { label: '按需模块', href: '#modules' },
      { label: '快速安装', href: '#install' },
      { label: '更新日志', href: '#changelog' }
    ],
    themeToggleLabel: '切换浅色或深色主题',
    installNavCta: '安装',
    hero: {
      badge: '已适配 Antigravity 2.35.1+',
      badgeNote: '零侵入本地插件',
      titleLine1: 'Antigravity 2.0 满血原生工作台',
      titleLine2: '装上即全能',
      lead: '1 个核心 + 9 个模块，默认安装 6 个：默认内置 agy-fast 加速引擎、右侧原生文件结构与原地编辑、1:1 Codex PowerSlider、AI 思考翻译与意图预测、双环额度水波浮窗与本地 53 周看板；顶栏 SSH 标签和内存优化默认安装，Prism 光学、多账号和免 TUN 代理按需安装。',
      primaryCta: '复制一句话，让 Agent 自动装好',
      primaryCtaCopied: '已复制安装指令，直接发给 Agent',
      secondaryLink: '查看命令行与 ZIP 安装',
      metaLicense: 'MIT 开源',
      metaPlatform: 'macOS 主力实测 | 含 Win / Linux / WSL2 兼容脚本',
      tabs: [
        { id: 'workbench', label: '工作台与文件树' },
        { id: 'telemetry', label: '用量看板与缓存' },
        { id: 'optics', label: 'Prism 光学试色' }
      ]
    },
    demo: {
      windowTitle: 'Antigravity Max — agy-max',
      searchHint: '⌘⌥F 搜索会话',
      bellLabel: '运行中 2',
      sidebarPriorityTitle: '优先事项',
      sidebarPriorityItems: [
        { title: '修复冷启动路由与侧栏挂载', meta: '运行中', active: true, badge: 'live' },
        { title: 'prod-gpu-01 训练日志排查', meta: 'SSH', active: false, badge: 'ssh' }
      ],
      sidebarFoldersTitle: '工作区与文件夹',
      sidebarFolders: [
        { name: 'agy-max', count: '6', active: true },
        { name: 'gpu-cluster-scripts', count: 'SSH', active: false },
        { name: '归档会话管理', count: '14', active: false }
      ],
      goalLabel: '/goal 目标进行中',
      goalText: '在右侧原生侧栏支持 UTF-8 文件原地编辑与保存冲突校验',
      goalStepsDone: '3 / 4',
      chatUserPrompt: '在文件结构预览里加一个原地编辑模式，保存前先比对修改时间防覆盖。',
      chatThought: '已定位 aux-file-tree.js 并检查 mtime 冲突保护路径',
      chatReply: '已为右侧「文件结构」预览接入原地编辑与原子落盘：按 ⌘S 会先核对磁盘修改时间，若已被其他程序改动会先弹窗确认。',
      diffFiles: '2 个文件已变更',
      composerPlaceholder: '继续对话，或输入 /goal、/code-review、/compact...',
      gitBranch: 'main',
      contextModeLabel: '切换圆环 / 水波试管',
      contextRingName: '圆环',
      contextVialName: '水波试管',
      contextUsed: '68%',
      contextDetail: '缓存复用 97.4%',
      speedValue: '148 tok/s',
      sidePanelTabs: ['概览', '文件结构'],
      fileTreeTitle: '文件结构',
      editBtn: '原地编辑',
      saveBtn: '保存 ⌘S',
      savedToast: '已比对修改时间并原子保存',
      editorHint: 'UTF-8 文本可直接改写，>192 KB 自动只读',
      telemetryStats: [
        { label: '本周请求', value: '312', sub: '含 SSH 远端会话' },
        { label: '缓存命中率', value: '97.4%', sub: '排除冷启动与压缩误报' },
        { label: '平均速度', value: '148 tok/s', sub: '首字延迟 1.8s' },
        { label: '短间隔掉缓存', value: '2 次', sub: '已自动标红可定位' }
      ],
      heatmapTitle: '53 周本地会话热力图',
      heatmapSub: '纯本地 SQLite 只读解析，不上传任何对话内容',
      anomalyTitle: '缓存异常追踪',
      anomalyRow: '14:22:08  |  agy-max  |  间隔 42s 缓存跌至 11%  |  疑似系统提示词变动',
      opticsTitle: '点击实时预览 Antigravity Max 内置的四套 Prism 光学配色',
      opticsSub: '以下为插件内置的真实配色方案。在「模块」页装上「界面与光学」后，到「设置 -> 界面与光学」一键生效，并可与水波试管自由组合。',
      palettes: [
        { id: 'crystal', name: 'Crystal 晶透', desc: '清爽蓝灰纸面，白天编码久看不累', mode: '浅色' },
        { id: 'obsidian', name: 'Obsidian 黑曜', desc: '深邃低眩光暗底，高亮钴蓝焦点', mode: '深色' },
        { id: 'alabaster', name: 'Alabaster 石膏', desc: '温润纸白质感，柔和赤陶强调色', mode: '浅色' },
        { id: 'warm', name: 'Warm 暖炭', desc: '低蓝光暖灰深底，夜间柔和护眼', mode: '深色' }
      ],
      gaugeToggleTitle: '上下文指示器形态',
      presetTitle: '场景预设',
      presets: ['Native 原生', 'Ultra 全开', 'Focus 专注', 'Eco 轻量']
    },
    screenshots: {
      heading: '真实客户端界面一览',
      subheading: '以下 9 张全部为 Antigravity 2.35.1+ 真实截图，点击图片可全屏放大查看细节。',
      zoomHint: '点击大图放大查看',
      closeLabel: '关闭预览',
      items: [
        {
          id: 'hero',
          tab: '完整工作台',
          title: '全能原生工作台总览',
          caption: '在不破坏 Antigravity 原生简洁结构的前提下，整合下置状态条、右侧原生辅助侧栏与多语言汉化。'
        },
        {
          id: 'composer',
          tab: '下置状态条',
          title: '输入框下置 Git 与遥测状态条',
          caption: '输入框下方集中呈现 Git 变更胶囊、上下文圆环或水波试管、缓存复用率与实时生成速度。'
        },
        {
          id: 'overview',
          tab: '右侧任务进度',
          title: '右侧概览任务阶段与当前额度',
          caption: '实时查看每步工具耗时、运行阶段和各模型组剩余配额，标题栏一键折叠不占空间。'
        },
        {
          id: 'dash-light',
          tab: '用量看板 (浅色)',
          title: '本地用量概览与 53 周热力图（浅色）',
          caption: '按周限额周期汇总请求数、Token、缓存命中率、参考费用、53 周活跃热力图与模型健康度。'
        },
        {
          id: 'dash-dark',
          tab: '用量看板 (深色)',
          title: '本地用量概览与模型对比（深色）',
          caption: '自动跟随客户端深浅主题，对比不同模型的 Token 占比、费用构成与平均吞吐速度。'
        },
        {
          id: 'requests',
          tab: '请求与掉缓存',
          title: '单次请求日志与异常掉缓存标红',
          caption: '按账号、模型、会话和状态筛选，自动标出短间隔异常掉缓存记录，排除冷启动与压缩误报。'
        },
        {
          id: 'accounts',
          tab: '多账号额度',
          title: '系统凭据库多账号切换与额度管理',
          caption: '可选模块「多账号切换」：通过系统原生钥匙串/凭据管理器隔离多个 Google 账号，集中查看 5 小时和周限额。'
        },
        {
          id: 'settings',
          tab: '多语言与光学',
          title: '六语界面与 Prism 光学设置面板',
          caption: '支持简/繁/粤/英/日/韩切换、按分类筛选设置、内置 agy-fast 开关与脱敏配置备份还原；装上「界面与光学」模块后可用场景预设与光学配色。'
        },
        {
          id: 'proxy',
          tab: '免 TUN 代理',
          title: '免 TUN 应用级独立代理',
          caption: '可选模块「免 TUN 独立代理」：无需全局 TUN，单独为 Antigravity 注入 HTTP / SOCKS5 代理，内置连通性测试与强制 HTTP/1.1。'
        }
      ]
    },
    capabilities: {
      heading: '为重度工程流重做每一处高频细节',
      subheading: '从减少 Agent 工具往返，到原生文件树原地编辑与跨机 SSH 协作，每一项都能直接在日常开发中省下实打实的时间。',
      cards: [
        {
          id: 'fast',
          title: '默认内置 agy-fast 极速引擎',
          desc: '装好即自动部署并发批量搜索、大纲提取、多文件原子修改与启动快照，大幅压缩工具往返轮次；不需要时可在设置页一键关闭，保留自定义规则。'
        },
        {
          id: 'filetree',
          title: '原生辅助侧栏「文件结构」与原地编辑',
          desc: '直接融入客户端右侧原生侧栏，支持实时过滤、代码 / 图片 / Notebook 预览与 ⌘S 原地编辑保存；右键可直达 Cursor / VS Code / Windsurf / Zed / Kiro 指定行列。'
        },
        {
          id: 'codex',
          title: '全套类 Codex 旗舰工作流与 AI 辅助',
          desc: '毫秒级本地 + SSH 会话全文搜索（⌘+⌥+F）、运行中会话铃铛与「优先事项」、拖拽会话跨项目移动或拖入输入框插入 @ 引用、长文本粘贴收成可编辑胶囊、1:1 Codex PowerSlider、AI 思考与步骤翻译、空闲输入框意图预测、/btw 子对话树与 /goal 悬浮目标栏。'
        },
        {
          id: 'prism',
          title: 'Prism 光学主题与水波试管（可选模块）',
          desc: '装上「界面与光学」即可使用 Codex、Claude Code 配色和 Crystal / Obsidian / Alabaster / Warm 四套光学配色，以及场景预设与水波试管上下文指示器；两段式推理滑杆记忆、长代码折叠与行内 Diff 默认就有。'
        },
        {
          id: 'telemetry',
          title: '双环额度、缓存保温与 53 周本地看板',
          desc: '模型旁内联 5h / 周双环额度与水波浮窗，纯本地只读解析 SQLite 与 JSONL，追踪缓存复用率、近 14 次请求速度折线与 CHECKPOINT 压缩用量，支持中文「万/亿」与人民币显示。缓存窗口按每个模型的实际命中记录估算，可选在到期前为空闲会话自动保温；数据库被占用时用量不清零、不倒退。'
        },
        {
          id: 'ssh-proxy',
          title: '顶栏 SSH 服务器栏与内存守护',
          desc: '窗口最上方的服务器栏在本机和各台 SSH 服务器之间切换，关闭标签后远端服务继续运行；服务器连不上 Google 时借本机网络，缺 Node.js 时自动装好并同步 Max。内存球显示各进程的实际占用，点一下清理闲置缓存和残留进程。'
        }
      ],
      visuals: {
        fastBefore: '常规串行工具调用',
        fastAfter: '内置 agy-fast 并发批处理',
        fastSwitch: '设置页可随时一键开关',
        fileTreeSave: 'mtime 冲突保护',
        codexSearch: '找到 18 条匹配轮次  |  12ms',
        codexBell: '2 个任务运行中',
        codexGoal: '/goal 悬浮胶囊支持暂停续跑',
        telemetryRate: '缓存复用率',
        telemetryAlert: '短间隔掉缓存已标红',
        sshInput: 'ssh -p 2222 root@gpu-01 MyPass',
        sshParsed: '自动提取 root@gpu-01:2222',
        sshDropped: '密码只用一次，不保存',
        proxyTag: '内存球一键清理',
        keyringTag: '远端借本机网络'
      }
    },
    modules: {
      heading: '按需模块：装你要的功能',
      subheading: '1 个轻量核心 + 9 个可热插拔模块。默认安装 6 个，另有 3 个可在「Antigravity Max -> 模块」页一键安装或卸载；没装的模块不加载、不占内存，也不显示多余设置。',
      defaultTitle: '默认安装',
      defaultBadge: '默认',
      optionalTitle: '按需安装',
      optionalBadge: '可选',
      points: ['GitHub Release 下载并做 SHA-256 校验', '断网自动改用内置离线副本', '卸载可保留配置或连同钥匙串凭据彻底清除', '从 v1.4.x 升级自动保留在用模块', 'agy-<模块名> 本地开发目录优先挂载']
    },
    credits: {
      heading: '开源透明，站在社区巨人的肩膀上',
      subheading: '零侵入挂载、MIT 开源、所有统计均在本地完成；清晰致谢每一份上游灵感与集成套件。',
      pillars: [
        {
          title: '为什么做成原生插件，而不是重造套壳？',
          body: '紧跟 Antigravity 2.35.1+ 官方原生能力和更新节奏，不用在「官方新特性」和「顺手的工作流」之间二选一。安装过程不改写客户端安装包，随时可一键还原或保留设置卸载。'
        },
        {
          title: '本地优先，敏感能力按需安装',
          body: '会话遥测、全文检索与文件编辑全部在本机完成，不向任何第三方服务器上传聊天内容。多账号切换与免 TUN 代理是可选模块，不装就不加载；凭据由操作系统原生钥匙串托管，卸载时可连同钥匙串里的凭据一起清除。'
        }
      ],
      tableTitle: '开源来源与致谢',
      upstreams: [
        {
          name: 'WhiteBr1ck/agy-powertools',
          url: 'https://github.com/WhiteBr1ck/agy-powertools',
          role: '核心底座衍生（MIT）',
          desc: '本机 CDP 挂载、SQLite/JSONL 遥测与 53 周看板、多语言底座、会话分支、系统凭据库多账号与免 TUN 代理。安装 agy-max 可无损自动迁移旧版设置。'
        },
        {
          name: 'RMvdesi/obsidian-prism',
          url: 'https://github.com/RMvdesi/obsidian-prism',
          role: '光学与交互规格借鉴（净室重实现）',
          desc: '四套深浅光学配色理念、场景预设、水波试管上下文指示器、推理档位滑杆、长代码折叠、行内 Diff 与工作台交互灵感。'
        },
        {
          name: 'INK-Q/agy-fast',
          url: 'https://github.com/INK-Q/agy-fast',
          role: '默认内置加速套件（MIT）',
          desc: '内置打包 batch_search、apply_edits、quick_outline、read_slices、run_checks 与 SessionStart 启动快照，可在设置页随时一键关闭。'
        },
        {
          name: 'imhanjie/agy-theme-pure',
          url: 'https://github.com/imhanjie/agy-theme-pure',
          role: '原生质感与细节借鉴（MIT）',
          desc: '系统右键菜单汉化、Codex 与 Claude Code 双模配色与字体平滑、上下文分项占用、12 秒冷启动自动重开与原生设置入口。'
        },
        {
          name: 'baocode-dev/baocode',
          url: 'https://github.com/baocode-dev/baocode',
          role: '对话交互设计借鉴（独立实现）',
          desc: '/btw 侧边对话子会话树、输入框行内图片胶囊（带编号、悬停预览）等多处对话交互设计。'
        }
      ],
      communityNote: '同时感谢 LINUX DO 社区在日常开发工具折腾与开源交流中提供的启发。',
      noticeLink: '查看第三方许可声明 (NOTICE.txt)'
    },
    install: {
      heading: '10 秒安装，无感接管旧配置',
      subheading: '优先复用本机 Node.js >= 22.13 或客户端自带 agy-node，无需 npm install 与管理员权限。',
      agentBadge: '最推荐',
      agentTitle: '方式一：一句话发给 Agent 全自动安装',
      agentDesc: '复制下面这段提示词，直接发给 Antigravity（或 Claude Code / Codex），它会自动阅读安装规范、静默完成安装并保留你的所有聊天记录与设置：',
      agentPrompt:
        '请帮我安装 Antigravity Max（https://github.com/wangbingnan136/agy-max）：先阅读仓库内的 docs/INSTALL_AGENT.md，按统一安装脚本静默安装，保留现有聊天记录与配置，不要强关当前窗口，装完核对版本并提醒我重启即可。',
      copyBtn: '复制提示词',
      copiedBtn: '已复制',
      cliTitle: '方式二：命令行与 Release ZIP 安装',
      cliDesc: '从 GitHub Releases 下载最新 ZIP 解压（或克隆仓库），在项目根目录运行对应脚本；覆盖安装会保留已有设置，应用内支持 SHA-256 校验更新与失败自动回滚。从 v1.4.4 或更早版本升级至 v1.4.6 时，请直接覆盖安装一次。',
      platforms: [
        {
          name: 'macOS',
          status: '主力实测',
          statusTone: 'tested',
          cmd: 'sh ./install.sh',
          note: '自动在 ~/Applications/Antigravity (Max).app 生成带原版图标的启动器。'
        },
        {
          name: 'Windows PowerShell',
          status: '含兼容脚本（待更多实测）',
          statusTone: 'community',
          cmd: 'powershell -NoProfile -ExecutionPolicy Bypass -File .\\install.ps1',
          note: '含 Windows + WSL2（NAT / Mirrored）桥接兼容代码，欢迎反馈体验。'
        },
        {
          name: 'Linux / WSL2',
          status: '含兼容脚本（待更多实测）',
          statusTone: 'community',
          cmd: 'sh ./install.sh',
          note: '卸载可运行 sh ./uninstall.sh，加 --keep-settings 保留个人偏好。'
        }
      ],
      copyCmdLabel: '复制命令',
      links: [
        { label: '前往 GitHub Releases 下载 ZIP', href: RELEASES_URL },
        { label: '阅读 Agent 安装规范', href: INSTALL_GUIDE_URL },
        { label: '查看 Prism 兼容说明', href: PRISM_DOC_URL }
      ]
    },
    changelog: {
      heading: '更新日志',
      subheading: '保持与 Antigravity 最新版本同步演进，每次发布均附带 SHA-256 校验与单元测试。',
      allReleasesLabel: '在 GitHub 查看全部版本',
      entries: [
        {
          version: 'v1.4.6',
          tag: '最新',
          title: '内存守护、SSH 服务器栏与按模型估算的缓存窗口',
          highlights: [
            '新增默认模块「内存加速与守护」：可拖动的内存球显示各进程的实际占用，点一下清理闲置会话缓存、残留进程和闲置数据库的 WAL 文件，不打断正在运行的任务；语言服务膨胀时可在全部空闲后重启。',
            '新增默认模块「顶栏服务器标签页」，取代原来的「SSH 远端工程」：在窗口最上方切换本机和各台服务器的原生远端窗口。远端连不上 Google 时可借本机网络，使用时需保持本机在线；支持的 Linux 主机可安装用户专用 Node.js 并同步 Max。旧服务缺少所需环境时可能重启一次，请先保存任务。',
            '缓存窗口按每个模型的实际命中记录估算，自动保温可守护多个空闲会话，保温与趁热压缩的会话数分别设上限。剩余额度阈值默认 15%，可设为 0；保温暂停不再等于缓存已冷。',
            '新增韩语界面，系统右键菜单和斜杠命令说明跟随界面语言；原生设置侧栏新增 Max 入口；「界面与光学」新增 Codex 与 Claude Code 配色。长文本胶囊发送前后都能编辑，1 至 32 MiB 的纯文本粘贴保存为本地文件引用。',
            '移除「额度耗尽自动切换账号」，手动切号不受影响。',
            'v1.4.5 可以在应用内更新；v1.4.4 或更早版本请用 ZIP 覆盖安装，不要先卸载。'
          ]
        },
        {
          version: 'v1.4.5',
          tag: '',
          title: '文档与原图粘贴、设置分类和升级兼容性',
          highlights: [
            'Windows 资源管理器可正常打开和定位文件；侧聊可将分隔标记之后的问答发送回主对话。侧栏支持移出项目，数据库被占用时可重试。目标编辑器更新了布局和键盘焦点。',
            '设置页新增分类导航与搜索，侧栏支持抽屉卡片，并增加日语界面。',
            '支持文档索引、长文本卡片和可选的高清原图粘贴。CSV 与 TSV 保留完整单元格，超出正文预算时使用原件索引或原生附件。',
            '修复 Node 22.13 用量漏计、供应商密钥管理和卸载失败后的重试，补全个人偏好的导出与恢复。',
            '从 v1.4.4 或更早版本升级到 v1.4.5，请从 Releases 下载 ZIP，解压后直接覆盖安装一次。旧更新器无法校验新版文档组件。'
          ]
        },
        {
          version: 'v1.4.4',
          tag: '',
          title: '隐式缓存热度胶囊、自动保温与「第 1 页」前缀锁',
          highlights: [
            '输入框下方新增 5 分钟隐式缓存倒计时胶囊；开启自动保温后，前台空闲的长对话每 4 分 15 秒后台无痕续命一次，用完次数仍未回来时趁热自动 /compact，命中率或额度过低自动熔断。',
            '焊死「第 1 页」系统提示词前缀，/goal 清单、行内图片与中途切换的开关一律挂到消息末尾，前缀缓存不再中途作废；新增「上下文与缓存」设置页，三个阈值可直接填写。',
            '/btw 侧边对话支持归档、恢复与永久删除；分叉会话与侧边对话不再重复计入父对话用量；修复冷启动登录后请求改写（压缩上限、阶段播报等）悄悄失效的问题。'
          ]
        },
        {
          version: 'v1.4.3',
          tag: '',
          title: 'AI 思考翻译与意图预测、Codex PowerSlider、双环额度水波浮窗与长文本转附件',
          highlights: [
            '新增 AI 思考实时流式/双语翻译、步骤与命令摘要批量翻译及空闲输入框灰字意图预测（Tab 填入），支持免登录 Google/Edge 或自定义 OpenAI / Responses / Anthropic / Gemini 供应商（密钥存系统钥匙串）。',
            '1:1 复刻 Codex 两段式弹簧 PowerSlider 推理档位弹层与极光粒子动效；模型旁新增 5h / 周限额单环与内外双环指示器及水波纹额度浮窗；长文本粘贴超阈值自动转为会话私有 pasted-N.txt 附件。',
            '把侧栏会话拖进输入框即可插入原生 @ 引用，并修复开启「重塑输入框卡片」后的语音按钮与录音高亮（感谢 @andrew05060414）；新增近期速度折线图、中文「万/亿」与人民币换算、CHECKPOINT 压缩计费及原生 update_steps 进度解析。',
            '新增窄窗口固定右侧概览、设置页搜索与重置二次确认、GitHub 更新限流 Atom 兜底、内置代理隧道与启动器 postUpdateMode；修复分屏与 /btw 未读残留、SSH :line:col 链接，并全面加固模块异常隔离、钥匙串清理与 SSH 远端边界。'
          ]
        },
        {
          version: 'v1.4.2',
          tag: '',
          title: '按需模块化、侧栏拖动移动会话、/btw 子对话树与「版本更新」页',
          highlights: [
            '拆成 1 个核心 + 8 个可热插拔模块：默认装 4 个常用模块，界面与光学、多账号、代理、SSH 远端工程在「Antigravity Max -> 模块」页按需安装（SHA-256 校验、断网用离线包、卸载可保留或清除数据）。从 v1.4.x 升级会保留你在用的模块。',
            '把会话拖到其他项目即可移动；/btw 侧边提问收在主对话下方并可折叠；调推理档位时原生模型列表不再闪烁。',
            '设置里的「全部」页换成「版本更新」，可一键自动更新并阅读发布说明；速度改为只算生成阶段的 tok/s，数据库被占用时用量不再清零或倒退。',
            'SSH 远端执行边界更安全、远端输出更干净，macOS 钥匙串完整保存大凭据，内置 agy-fast 升级到 v0.3.2。从 v1.4.1 及更早版本升级需手动重装一次，之后恢复应用内更新。'
          ]
        },
        {
          version: 'v1.4.1',
          tag: '',
          title: 'SSH 连接与传文件更稳、图片右键菜单修复、下线本地壁纸',
          highlights: [
            'SSH 握手被中途断开时自动重试一次（命令尚未执行，不会重复运行）；持续失败会提示是网络或网关问题，不再误报为密钥错误。',
            '服务器没有 sftp 子系统时，传文件自动改用旧版 scp 协议；一键免密改为给每台服务器单独生成密钥，并启用 IdentitiesOnly 防止认证次数被用光。',
            '修复 [Image #N] 图片芯片吞掉右键、图片右键菜单弹不出来的问题。',
            '下线几乎看不见、还会挤压聊天布局的本地壁纸功能，旧设置中的壁纸项自动忽略。升级后需完全退出并重新打开 Antigravity。'
          ]
        },
        {
          version: 'v1.4.0',
          tag: '',
          title: '单窗口 SSH 远程项目、行内图片引用芯片、插件市场动态翻译与 Win11 深度兼容',
          highlights: [
            '在「创建项目 -> 远程 -> + Add Resource」新增 SSH 服务器入口，单窗口免远端二次授权管理 Linux 服务器，打通内置 MCP、不断流后台长任务、远端看图/Notebook、项目级 Skill/插件筛选、远程文件树与 Git Diff、跨机互传及内置终端。',
            '新增 [Image #N] 行内图片引用芯片与高清灯箱，以及长用户消息气泡「展开 / 收起」切换，阅读与发图更顺手。',
            '插件市场与详情页支持动态中文翻译与本地缓存，随语言设置即时切换。',
            '全面加固 Windows 11 凭据库、SSH 路径解析、回环免代理直连与安装竞态重试，并同步最新上游 Prism 与工作台体验修复。'
          ]
        },
        {
          version: 'v1.3.0',
          tag: '',
          title: '文件树原地编辑、Kiro / 系统编辑器兜底与 /goal 暂停续跑',
          highlights: [
            '右侧原生「文件结构」支持原地编辑 UTF-8 代码与文本文件，⌘S / Ctrl+S 保存前自动比对修改时间防覆盖，采用临时文件原子替换并保留 CRLF 换行。',
            '首选外部编辑器新增 Kiro 与「系统文本编辑器」兜底，未装任何 IDE 时自动用系统自带编辑器打开文件、文件管理器打开目录。',
            '重构 /goal 悬浮目标胶囊与行内验收清单，中止或流异常时自动暂停，点「继续」自动派发续跑回合。',
            '修复新建会话的辅助侧栏文件树挂载，兼容 plugin:// 侧车页面宿主。'
          ]
        },
        {
          version: 'v1.2.0',
          tag: '',
          title: '全面适配 Antigravity 2.35.1+ 与原生辅助侧栏「文件结构」',
          highlights: [
            '深度适配新版客户端侧栏置顶、路由过渡时序与 Helper 包路径，根治新版冷启动白屏与 React #311。',
            '右侧原生辅助侧栏集成「文件结构」标签页，支持实时过滤、代码 / 图片 / .ipynb 预览以及未绑定工作区时挂载文件夹。',
            '侧栏「优先事项」支持时间窗持久化，新增类 Codex 已归档会话批量还原与删除管理器。',
            '/compact 后即时投影上下文占用，超 12 个会话库启用增量 SQLite 缓存并加固回环代理与多账号防护。'
          ]
        },
        {
          version: 'v1.1.0',
          tag: '',
          title: '默认内置 agy-fast 加速引擎与完整开源致谢公示',
          highlights: [
            '随安装包内置 INK-Q/agy-fast，安装后自动部署启用，并在设置页提供一键开关且保留自定义 *.local.md 规则。',
            '在双语文档、NOTICE.txt 与应用内「关于」页完善开源来源与第三方许可致谢。'
          ]
        },
        {
          version: 'v1.0.0',
          tag: '',
          title: 'Antigravity Max 独立品牌首发',
          highlights: [
            '确立全能工作台路线，支持一键无损接管旧版 agy-powertools 配置、目标记录与系统凭据库多账号。',
            '整合输入框下置 Git 与遥测状态条、⌘+⌥+F 全文会话搜索、Prism 光学主题、水波试管、SSH 命令粘贴解析与免 TUN 独立代理。'
          ]
        }
      ]
    },
    footer: {
      license: 'MIT 开源协议',
      links: [
        { label: 'GitHub', href: REPO_URL },
        { label: 'Releases', href: RELEASES_URL },
        { label: '反馈问题', href: ISSUES_URL },
        { label: '第三方声明', href: NOTICE_URL },
        { label: 'English', href: '../' }
      ]
    }
  },

  en: {
    lang: 'en',
    title: 'Antigravity Max — All-in-One Native Workbench for Antigravity 2.0',
    description:
      'Flagship native workbench plugin for Antigravity 2.0: 1 core + 9 modules with the built-in agy-fast accelerator, native Side Panel File Tree with inline editing, 1:1 Codex PowerSlider, AI thinking translation & intent prediction, dual-ring wavy quota, and a local 53-week dashboard; native SSH tabs and memory tools ship by default. Prism optics, multi-account switching and the no-TUN proxy install on demand.',
    brand: 'Antigravity Max',
    altLangLabel: '中文',
    altLangHref: './zh/',
    nav: [
      { label: 'Screenshots', href: '#screenshots' },
      { label: 'Capabilities', href: '#capabilities' },
      { label: 'Modules', href: '#modules' },
      { label: 'Install', href: '#install' },
      { label: 'Changelog', href: '#changelog' }
    ],
    themeToggleLabel: 'Toggle light or dark theme',
    installNavCta: 'Install',
    hero: {
      badge: 'Ready for Antigravity 2.35.1+',
      badgeNote: 'Non-invasive local plugin',
      titleLine1: 'The flagship native workbench',
      titleLine2: 'for Antigravity 2.0',
      lead: 'One core and nine modules, six installed by default: the built-in agy-fast accelerator, native Side Panel File Tree with inline editing, 1:1 Codex PowerSlider, AI thinking translation & intent prediction, dual-ring wavy quota, and local 53-week telemetry, with native SSH tabs and memory tools. Add Prism optics, multi-account switching and the no-TUN proxy on demand.',
      primaryCta: 'Copy one-line prompt for your Agent',
      primaryCtaCopied: 'Prompt copied — paste it to your Agent',
      secondaryLink: 'View CLI & ZIP install',
      metaLicense: 'MIT Open Source',
      metaPlatform: 'Tested on macOS | Win / Linux / WSL2 scripts included',
      tabs: [
        { id: 'workbench', label: 'Workbench & File Tree' },
        { id: 'telemetry', label: 'Dashboard & Cache' },
        { id: 'optics', label: 'Live Prism Optics' }
      ]
    },
    demo: {
      windowTitle: 'Antigravity Max — agy-max',
      searchHint: '⌘⌥F Search chats',
      bellLabel: '2 Active',
      sidebarPriorityTitle: 'Priority',
      sidebarPriorityItems: [
        { title: 'Cold-start router & side panel fix', meta: 'Running', active: true, badge: 'live' },
        { title: 'prod-gpu-01 training log audit', meta: 'SSH', active: false, badge: 'ssh' }
      ],
      sidebarFoldersTitle: 'Workspaces & Folders',
      sidebarFolders: [
        { name: 'agy-max', count: '6', active: true },
        { name: 'gpu-cluster-scripts', count: 'SSH', active: false },
        { name: 'Archived chats', count: '14', active: false }
      ],
      goalLabel: '/goal Active',
      goalText: 'Add inline UTF-8 text editing with mtime conflict checks inside Side Panel File Tree',
      goalStepsDone: '3 / 4',
      chatUserPrompt: 'Add inline editing to the File Tree preview and verify mtime before overwriting.',
      chatThought: 'Mapped aux-file-tree.js and wired atomic temp-file replacement',
      chatReply: 'Inline editing is live in the right File Tree tab. Pressing ⌘S compares disk mtime first and asks before overwriting external changes.',
      diffFiles: '2 files changed',
      composerPlaceholder: 'Continue chatting, or run /goal, /code-review, /compact...',
      gitBranch: 'main',
      contextModeLabel: 'Switch Ring / Liquid Vial',
      contextRingName: 'Ring',
      contextVialName: 'Liquid Vial',
      contextUsed: '68%',
      contextDetail: '97.4% cache hit',
      speedValue: '148 tok/s',
      sidePanelTabs: ['Overview', 'File Tree'],
      fileTreeTitle: 'File Tree',
      editBtn: 'Edit inline',
      saveBtn: 'Save ⌘S',
      savedToast: 'Verified mtime and saved atomically',
      editorHint: 'Edit UTF-8 text in place; files >192 KB stay read-only',
      telemetryStats: [
        { label: 'Weekly calls', value: '312', sub: 'Local + SSH transcripts' },
        { label: 'Cache hit rate', value: '97.4%', sub: 'Cold starts filtered out' },
        { label: 'Avg speed', value: '148 tok/s', sub: '1.8s time to first token' },
        { label: 'Cache drops', value: '2 flagged', sub: 'Short-interval alerts' }
      ],
      heatmapTitle: '53-week local activity heatmap',
      heatmapSub: 'Read-only local SQLite parsing — zero telemetry leaves your machine',
      anomalyTitle: 'Cache anomaly detector',
      anomalyRow: '14:22:08  |  agy-max  |  42s gap dropped to 11%  |  System prompt changed',
      opticsTitle: 'Preview all four built-in Prism optical palettes live',
      opticsSub: 'Real palettes bundled in Antigravity Max. Install the Interface & Optics module, then switch them live in Settings -> Interface & Optics and pair freely with the Ring or Liquid Vial gauge.',
      palettes: [
        { id: 'crystal', name: 'Crystal', desc: 'Crisp cool paper tone built for bright daylight sessions', mode: 'Light' },
        { id: 'obsidian', name: 'Obsidian', desc: 'Low-glare dark slate anchored by cobalt focus accents', mode: 'Dark' },
        { id: 'alabaster', name: 'Alabaster', desc: 'Warm editorial paper with muted terracotta highlights', mode: 'Light' },
        { id: 'warm', name: 'Warm Charcoal', desc: 'Soft low-blue dark canvas for late-night coding', mode: 'Dark' }
      ],
      gaugeToggleTitle: 'Context indicator style',
      presetTitle: 'Scene presets',
      presets: ['Native', 'Ultra', 'Focus', 'Eco']
    },
    screenshots: {
      heading: 'Real screenshots, zero mockups',
      subheading: 'Every screen below is captured directly from Antigravity 2.35.1+. Click any preview to inspect full resolution.',
      zoomHint: 'Click preview to zoom',
      closeLabel: 'Close lightbox',
      items: [
        {
          id: 'hero',
          tab: 'Full Workbench',
          title: 'All-in-one native workbench overview',
          caption: 'Integrates the under-card status strip, native right Side Panel, and clean localization without altering Antigravity’s native core.'
        },
        {
          id: 'composer',
          tab: 'Composer Strip',
          title: 'Under-card Git & telemetry status strip',
          caption: 'See Git diff counts, context ring or liquid vial, cache reuse, and live generation speed right below the composer.'
        },
        {
          id: 'overview',
          tab: 'Overview Panel',
          title: 'Live execution steps and remaining quota',
          caption: 'Track active stages, per-step timings, and remaining quotas per model group in a collapsible right Overview card.'
        },
        {
          id: 'dash-light',
          tab: 'Dashboard (Light)',
          title: 'Local usage dashboard & 53-week heatmap (Light)',
          caption: 'Summarizes weekly requests, tokens, cache hit rate, reference cost, 53-week activity heatmap, and model health.'
        },
        {
          id: 'dash-dark',
          tab: 'Dashboard (Dark)',
          title: 'Local usage dashboard & model breakdown (Dark)',
          caption: 'Follows dark mode automatically, comparing token share, estimated cost, cache efficiency, and throughput across models.'
        },
        {
          id: 'requests',
          tab: 'Requests & Cache',
          title: 'Per-request log & cache-drop flagging',
          caption: 'Filter by account, model, chat, and status while flagging short-interval cache drops without false positives from cold starts.'
        },
        {
          id: 'accounts',
          tab: 'Multi-Account',
          title: 'OS-keyring multi-account & quota switcher',
          caption: 'Optional Multi-Account Switcher module: isolate and switch multiple Google accounts locally via system keyrings with unified 5-hour and weekly quota visibility.'
        },
        {
          id: 'settings',
          tab: 'Languages & Optics',
          title: 'Six-language UI & Prism optical settings',
          caption: 'Switch UI languages, filter settings by category, toggle the built-in agy-fast accelerator, and back up sanitized JSON live; scene presets and optical themes arrive with the Interface & Optics module.'
        },
        {
          id: 'proxy',
          tab: 'No-TUN Proxy',
          title: 'App-scoped HTTP / SOCKS5 proxy',
          caption: 'Optional Standalone Proxy module: route only Antigravity without a system TUN driver, with connectivity tests and Force HTTP/1.1.'
        }
      ]
    },
    capabilities: {
      heading: 'Rebuilt around every high-frequency coding loop',
      subheading: 'From cutting agent tool round trips to editing project files in place and inspecting SSH sessions, every module earns its seat in daily engineering.',
      cards: [
        {
          id: 'fast',
          title: 'Built-in agy-fast accelerator (toggleable)',
          desc: 'Auto-deploys batched search, symbol outlines, atomic multi-file edits, concurrent checks, and startup snapshots out of the box. Turn off anytime in Settings without losing *.local.md rules.'
        },
        {
          id: 'filetree',
          title: 'Native Side Panel File Tree & inline edit',
          desc: 'Lives inside Antigravity’s native right Side Panel with instant filtering, code / image / notebook previews, ⌘S inline editing, and exact line:col jumps into Cursor, VS Code, Windsurf, Zed, or Kiro.'
        },
        {
          id: 'codex',
          title: 'Codex-style workflow suite & AI Assist',
          desc: 'Millisecond local + SSH chat search (⌘+⌥+F), active-sessions bell & Priority list, drag chats across projects or into the composer as @ mentions, editable long-paste chips, 1:1 Codex PowerSlider, AI thinking/step translation, ghost-text intent prediction, /btw tree, and /goal bar.'
        },
        {
          id: 'prism',
          title: 'Prism optics & liquid vial gauge (optional module)',
          desc: 'Install Interface & Optics for Codex and Claude Code palettes, four optical palettes (Crystal, Obsidian, Alabaster, Warm), scene presets, and the liquid vial context indicator; two-stage reasoning slider memory, code folding, and inline step diffs ship by default.'
        },
        {
          id: 'telemetry',
          title: 'Dual-ring quota, cache keep-alive & 53-week dashboard',
          desc: 'Inline 5h / weekly dual-ring quota and wavy breakdown popover next to the model selector, plus local SQLite/JSONL analytics tracking cache reuse, 14-request speed sparklines, and CHECKPOINT compaction usage. The cache window is estimated from the observed hits of each model, with optional keep-alive for idle conversations before it expires. Chinese units and live CNY rates are supported, and usage never rolls back on locked DBs.'
        },
        {
          id: 'ssh-proxy',
          title: 'Top-bar SSH server bar & memory guard',
          desc: 'The server bar at the top of the window switches between the local machine and each SSH server, and closing a tab keeps its remote service running. A server that cannot reach Google uses the desktop connection, and a missing Node.js is installed along with Max. The memory orb shows what each process really uses and clears idle caches and orphan processes in one click.'
        }
      ],
      visuals: {
        fastBefore: 'Serial tool round trips',
        fastAfter: 'Built-in agy-fast batching',
        fastSwitch: 'One-click toggle in Settings',
        fileTreeSave: 'mtime safety guard',
        codexSearch: '18 matching turns  |  12ms',
        codexBell: '2 tasks running',
        codexGoal: '/goal pill with auto-pause & resume',
        telemetryRate: 'Cache reuse',
        telemetryAlert: 'Short-gap cache drop flagged',
        sshInput: 'ssh -p 2222 root@gpu-01 MyPass',
        sshParsed: 'Parsed root@gpu-01:2222',
        sshDropped: 'Password used once, never stored',
        proxyTag: 'One-click memory cleanup',
        keyringTag: 'Remote uses desktop network'
      }
    },
    modules: {
      heading: 'Modules: install only what you use',
      subheading: 'One lightweight core and nine modules. Six ship by default. Manage the three optional modules from Antigravity Max -> Modules. Modules you skip never load, use no memory, and add no settings.',
      defaultTitle: 'Installed by default',
      defaultBadge: 'Default',
      optionalTitle: 'Install on demand',
      optionalBadge: 'Optional',
      points: ['SHA-256 verified downloads from GitHub Releases', 'Bundled offline copy when you are offline', 'Uninstall keeps settings or purges them with keychain credentials', 'Upgrades from v1.4.x keep the modules you use', 'agy-<module> Dev-Local folders mount first']
    },
    credits: {
      heading: 'Open source, built openly on community craft',
      subheading: 'Non-invasive mounting, MIT licensed, local-first privacy, and clear credit to every upstream project that shaped it.',
      pillars: [
        {
          title: 'Why a native plugin instead of a separate wrapper?',
          body: 'Staying natively inside Antigravity 2.35.1+ means you keep every upstream feature the day it ships while gaining an opinionated workbench. The installer never modifies the app binary and cleanly uninstalls anytime.'
        },
        {
          title: 'Local-first privacy, sensitive tools on demand',
          body: 'Telemetry, full-text search, and file previews run locally without sending conversations anywhere. Multi-account switching and the no-TUN proxy are optional modules that never load until you install them; credentials live in the OS keyring and can be purged with the module.'
        }
      ],
      tableTitle: 'Open-Source Origins & Credits',
      upstreams: [
        {
          name: 'WhiteBr1ck/agy-powertools',
          url: 'https://github.com/WhiteBr1ck/agy-powertools',
          role: 'Core foundation (MIT)',
          desc: 'Local CDP mounting, SQLite/JSONL telemetry & 53-week dashboard, multilingual base, session branching, OS-keyring multi-account, and no-TUN proxy with seamless migration.'
        },
        {
          name: 'RMvdesi/obsidian-prism',
          url: 'https://github.com/RMvdesi/obsidian-prism',
          role: 'Optical & UX inspiration (clean-room)',
          desc: 'Four optical palettes, scene presets, liquid vial context indicator, reasoning slider, code folding, inline step diffs, and workbench design language.'
        },
        {
          name: 'INK-Q/agy-fast',
          url: 'https://github.com/INK-Q/agy-fast',
          role: 'Bundled default accelerator (MIT)',
          desc: 'Bundles batch_search, apply_edits, quick_outline, read_slices, run_checks, and SessionStart snapshots out of the box with a one-click Settings toggle.'
        },
        {
          name: 'imhanjie/agy-theme-pure',
          url: 'https://github.com/imhanjie/agy-theme-pure',
          role: 'Native polish and details (MIT)',
          desc: 'Localized system context menus, Codex and Claude Code dual-mode palettes with font smoothing, per-category context usage, the 12-second cold-start reopen, and the stock Settings entry.'
        },
        {
          name: 'baocode-dev/baocode',
          url: 'https://github.com/baocode-dev/baocode',
          role: 'Chat interaction design reference (independent implementation)',
          desc: 'The nested /btw side-chat tree, numbered inline image chips with hover preview, and other chat interaction designs.'
        }
      ],
      communityNote: 'Also grateful to the LINUX DO community for everyday tooling ideas and open-source discussion.',
      noticeLink: 'Read third-party notices (NOTICE.txt)'
    },
    install: {
      heading: 'Install in 10 seconds, keep all your settings',
      subheading: 'Uses Node.js >= 22.13 or falls back to Antigravity’s bundled agy-node. Zero npm install and no admin privileges required.',
      agentBadge: 'Recommended',
      agentTitle: 'Option 1: One-line prompt for your Agent',
      agentDesc: 'Copy this prompt and send it to Antigravity (or Claude Code / Codex). It reads the guide, installs silently, and preserves your existing chats and preferences:',
      agentPrompt:
        'Please install Antigravity Max from https://github.com/wangbingnan136/agy-max : read docs/INSTALL_AGENT.md first, run the unified installer without closing my active window, keep my existing chats and settings intact, and verify the installed version when done.',
      copyBtn: 'Copy prompt',
      copiedBtn: 'Copied',
      cliTitle: 'Option 2: Command line & Release ZIP',
      cliDesc: 'Download and extract the latest ZIP from GitHub Releases (or clone the repo), then run the installer. Re-installing preserves preferences, and in-app updates verify SHA-256 with automatic rollback. Use this ZIP overlay once when upgrading to v1.4.6 from v1.4.4 or earlier.',
      platforms: [
        {
          name: 'macOS',
          status: 'Primary tested',
          statusTone: 'tested',
          cmd: 'sh ./install.sh',
          note: 'Generates ~/Applications/Antigravity (Max).app with the native icon for your Dock.'
        },
        {
          name: 'Windows PowerShell',
          status: 'Scripts included (untested)',
          statusTone: 'community',
          cmd: 'powershell -NoProfile -ExecutionPolicy Bypass -File .\\install.ps1',
          note: 'Includes Windows + WSL2 (NAT / Mirrored) compatibility scripts; feedback and PRs welcome.'
        },
        {
          name: 'Linux / WSL2',
          status: 'Scripts included (untested)',
          statusTone: 'community',
          cmd: 'sh ./install.sh',
          note: 'Uninstall via sh ./uninstall.sh, or pass --keep-settings to retain preferences.'
        }
      ],
      copyCmdLabel: 'Copy command',
      links: [
        { label: 'Download ZIP on GitHub Releases', href: RELEASES_URL },
        { label: 'Read Agent installation guide', href: INSTALL_GUIDE_URL },
        { label: 'View Prism compatibility notes', href: PRISM_DOC_URL }
      ]
    },
    changelog: {
      heading: 'Changelog',
      subheading: 'Continuously aligned with the latest Antigravity releases, shipped with SHA-256 bundles and unit tests.',
      allReleasesLabel: 'View all releases on GitHub',
      entries: [
        {
          version: 'v1.4.6',
          tag: 'Latest',
          title: 'Memory guard, SSH server bar and per-model cache windows',
          highlights: [
            'New default module, Memory Booster & Guard: a draggable memory orb shows what each process really uses. One click clears idle conversation caches, orphan processes and idle database WAL files without interrupting running tasks, and an oversized language server can be restarted once everything is idle.',
            'New default module, Top-Bar SSH Server Tabs, replaces Single-Window SSH Projects: switch between native local and remote windows from the top of the window. A host that cannot reach Google can use the desktop connection while the desktop is online. Supported Linux hosts can install a user-local Node.js and sync Max. Save active work: a service missing the required environment may restart once.',
            'Cache windows are estimated from the observed hits of each model. Keep-alive can cover several idle conversations, with separate limits for keep-alive and hot compaction. Low quota pauses keep-alive without hiding cache warmth; the threshold defaults to 15% and can be turned off.',
            'Korean is available, and system context menus and slash command descriptions follow the interface language. The stock Settings sidebar has a Max entry, and Interface & Optics adds Codex and Claude Code palettes. Long-paste chips can be edited before and after sending, and plain-text pastes from 1 to 32 MiB are saved as local file mentions.',
            'Removed automatic account switching on quota exhaustion; manual switching is unchanged.',
            'Update in-app from v1.4.5. From v1.4.4 or earlier, install the release ZIP over the current copy without uninstalling.'
          ]
        },
        {
          version: 'v1.4.5',
          tag: '',
          title: 'Document and image paste, settings navigation and upgrade compatibility',
          highlights: [
            'Open and reveal files in Windows Explorer. Send verified side-chat turns back to their parent, remove chats from a project in the sidebar, and retry a move if its database is busy. The goal editor has a refreshed layout and visible keyboard focus.',
            'Browse settings by category or search, use drawer cards in the sidebar, and select Japanese as the interface language.',
            'Document indexes, long-paste chips and optional full-resolution image paste are available. CSV and TSV cells retain their full contents, with an original-file index or native attachment for larger documents.',
            'Fixed usage undercounting on Node 22.13, provider key handling, and retrying a failed uninstall. Configuration backups now include document, paste and image preferences.',
            'To upgrade from v1.4.4 or earlier to v1.4.5, download the release ZIP, extract it and install over your current copy once. Older updaters cannot validate the new document component.'
          ]
        },
        {
          version: 'v1.4.4',
          tag: '',
          title: 'Implicit cache warmth pill, auto keep-alive, and Page-1 prefix lock',
          highlights: [
            'A 5-minute implicit cache countdown pill now sits under the composer; with auto keep-alive on, idle long chats get a silent, reverted ping every 4m15s, then a warm /compact once pings run out, pausing itself on low hit rate or low quota.',
            'The Page-1 system prompt is frozen so /goal checklists, inline images, and mid-session toggles go to the end of the message instead of invalidating the cached prefix; a new Context & Cache settings tab exposes three fill-in thresholds.',
            '/btw side chats can be archived, restored, and permanently deleted; forked and side chats no longer double-count parent usage; request overrides (compaction target, stage updates, etc.) no longer silently stop working after a cold-start login.'
          ]
        },
        {
          version: 'v1.4.3',
          tag: '',
          title: 'AI thinking translation & intent prediction, Codex PowerSlider, dual-ring wavy quota, and long-paste attachments',
          highlights: [
            'Added streaming/bilingual thinking translation, batched step and command summary translation, and empty-composer ghost-text intent prediction (Tab to insert), backed by free Google/Edge Translate or custom OpenAI / Responses / Anthropic / Gemini providers in the OS keychain.',
            'Replicated the 1:1 Codex two-stage spring-physics PowerSlider with Max aurora & particle effects; added an inline 5h / weekly single- or dual-ring quota indicator with an animated wavy popover; auto-attached long plain-text pastes as private pasted-N.txt files.',
            'Drop sidebar conversations onto the composer to insert @ mentions and fixed voice buttons with "Restyle composer card" on (thanks @andrew05060414); added a 14-request speed sparkline, Chinese 万/亿 units & live CNY rates, CHECKPOINT compaction usage, and native update_steps progress.',
            'Added narrow-window Overview pinning, live settings search & two-step Reset guard, GitHub Atom feed update fallback, built-in HTTP/SOCKS5 proxy tunneling, and launcher postUpdateMode; fixed split-pane and /btw unread state, SSH :line:col links, per-module script isolation, keychain purges, and SSH boundary checks.'
          ]
        },
        {
          version: 'v1.4.2',
          tag: '',
          title: 'Modular install, drag conversations between projects, nested /btw side chats, and an Updates tab',
          highlights: [
            'Split into 1 core + 8 hot-pluggable modules: 4 everyday modules by default, while Optics, Multi-Account, Proxy and SSH Projects install on demand from Antigravity Max -> Modules (SHA-256 verified, offline fallback, keep or purge data on uninstall). Upgrades from v1.4.x keep the modules you use.',
            'Drag a conversation onto another project; /btw side questions fold under their main conversation; the native model list no longer flashes when adjusting effort.',
            'The "All" settings tab became "Updates" with one-click auto-update and release notes; speed now counts decode-phase tok/s and usage stats never zero out or roll back on a locked database.',
            'Safer SSH boundary and cleaner remote output, full-size macOS Keychain secrets, and agy-fast v0.3.2. Upgrading from v1.4.1 or earlier needs one manual reinstall; in-app updates work again afterwards.'
          ]
        },
        {
          version: 'v1.4.1',
          tag: '',
          title: 'Sturdier SSH connections and transfers, image context menu fix, local wallpaper removed',
          highlights: [
            'A dropped SSH handshake is retried once (the command had not started, so it never runs twice); persistent failures are reported as network or gateway problems instead of a wrong key.',
            'Transfers fall back to the legacy scp protocol on servers without sftp, and one-click passwordless login now creates a dedicated key per server with IdentitiesOnly enabled.',
            'Fixed [Image #N] image chips swallowing right clicks, which kept the image context menu from opening.',
            'Removed the barely visible local wallpaper that squeezed the chat layout; leftover wallpaper settings are ignored. Fully quit and reopen Antigravity after upgrading.'
          ]
        },
        {
          version: 'v1.4.0',
          tag: '',
          title: 'Single-window SSH Remote Projects, inline image chips, dynamic marketplace translation & Win11 hardening',
          highlights: [
            'Added SSH Server under Create Project -> Remote -> + Add Resource for single-window Linux remote projects without remote re-auth, complete with built-in MCP, detached long-running jobs, remote image/notebook viewing, per-project Skill/Plugin scoping, remote File Tree & Git Diff, cross-machine transfers, and built-in SSH Terminal.',
            'Added [Image #N] inline image mention chips with lightbox navigation and a Show more / Show less toggle for long clamped user messages.',
            'Added dynamic Chinese translation with caching for the plugin marketplace catalog and detail views.',
            'Hardened Windows 11 Credential Manager, loopback CDP proxy bypass, SSH path handling, and staging retries, alongside upstream Prism and workbench fixes.'
          ]
        },
        {
          version: 'v1.3.0',
          tag: '',
          title: 'Inline File Tree editing, Kiro & system editor fallback, and /goal resume',
          highlights: [
            'Edit UTF-8 code and text files right inside the Side Panel File Tree preview; ⌘S / Ctrl+S verifies file mtime before atomic replacement and preserves CRLF line endings.',
            'Added Kiro and System text editor fallback to Preferred external editor so files still open cleanly even when no IDE is installed.',
            'Redesigned floating /goal pill and inline checklist with auto-pause on abort and one-click continuation turn dispatch.',
            'Fixed File Tree mounting in brand-new chats and added support for plugin:// sidecar page hosts.'
          ]
        },
        {
          version: 'v1.2.0',
          tag: '',
          title: 'Antigravity 2.35.1+ compatibility & native Side Panel File Tree',
          highlights: [
            'Adapted sidebar pinning, router lifecycle, and macOS Helper bundle paths to eliminate cold-start white screens and React #311 errors.',
            'Integrated a dedicated File Tree tab right inside Antigravity’s native right Side Panel with filtering, code / image / .ipynb previews, and folder mounting.',
            'Added persisted Priority time windows and a Codex-style archived chats manager with batch restore and deletion.',
            'Immediate post-/compact context projection, incremental SQLite caching for >12 session DBs, and loopback / multi-account hardening.'
          ]
        },
        {
          version: 'v1.1.0',
          tag: '',
          title: 'Bundled agy-fast accelerator & open-source attribution',
          highlights: [
            'Bundled INK-Q/agy-fast out of the box with a one-click Settings toggle that safely preserves custom *.local.md rules.',
            'Added clear open-source credits across bilingual docs, NOTICE.txt, and Settings -> About.'
          ]
        },
        {
          version: 'v1.0.0',
          tag: '',
          title: 'Initial Antigravity Max standalone release',
          highlights: [
            'Launched the all-in-one workbench with seamless settings, goals, and keyring migration from agy-powertools.',
            'Unified under-card Git & telemetry strip, ⌘+⌥+F full-text search, Prism optics, liquid vial gauge, SSH paste parsing, and no-TUN proxy.'
          ]
        }
      ]
    },
    footer: {
      license: 'MIT License',
      links: [
        { label: 'GitHub', href: REPO_URL },
        { label: 'Releases', href: RELEASES_URL },
        { label: 'Issues', href: ISSUES_URL },
        { label: 'Third-party notices', href: NOTICE_URL },
        { label: '简体中文', href: './zh/' }
      ]
    }
  }
};
