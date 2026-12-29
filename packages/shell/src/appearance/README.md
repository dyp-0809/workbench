# 工作台外观

在顶部「外观与布局」或「设置 → 个性化」打开。预览仅改变根节点属性，取消和 Esc 恢复快照，保存后仅作用于当前浏览器。已有明暗开关和全局搜索继续共用 x-assistant-theme。其他属性存放在 workbench.appearance.v1，不写入业务数据库。

## 扩展

1. 在 registry.js 的 themes 增加稳定 id 和明暗名称。首项是缺失或无效配置的回退值。
2. 参照 themes/mountain.css 新增样式，在 Appearance.jsx 导入。按 data-theme 和 data-swatch 覆盖语义变量，深色用根节点 dark 类。插画可替换 --landscape 或设为 none。
3. 新布局在 groups 的 layout 追加选项，使用 layout.css 切换布局。间距单独维护在 density.css。保持页面组件挂载，避免按外观设置更改 React key。导航始终复用同一份模块和偏好配置。
4. 业务页使用 Appica 语义色。画布图表通过 useChartColors 读取实际颜色，禁止在业务组件内判断主题名称。

## 回归

执行 npm test 和 npm run build:hub。使用临时数据在首页检查周历跨年、长称呼、空态和新增待办。在 AI 助手输入草稿后交叉预览各配色、明暗、导航和密度，核对草稿及路由不变。检查 Esc、保存后刷新、旧偏好回退、窄屏菜单和键盘搜索。
