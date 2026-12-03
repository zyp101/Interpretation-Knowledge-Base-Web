# 全国主要农作物遥感解译知识库 · 公开展示平台

> 本仓库仅用于展示平台界面与功能，**不含任何真实解译数据**。

## 数据声明

- 页面加载的 `national/national_kb.json`、`national/phenology_national.json` 以及 `national/images/demo_*.png` **全部由程序生成**，是合成示例数据。
- 示例记录不代表任何县的真实作物、时相、解译标志或影像情况；图片为占位示意图，不是卫星影像。
- 页面顶部有「合成示例模式」横幅持续提示。
- 真实解译数据保存在私有库 `zyp101/Interpretation-Knowledge-Base`，不通过本公开库或 GitHub Pages 发布。

## 在线访问

GitHub Pages：`https://zyp101.github.io/Interpretation-Knowledge-Base-Web/`

公开页面可完整演示：

- 全国 / 省 / 市 / 县四级地图下钻与物候日历联动
- 按品种筛选、全文搜索
- 解译卡片、前后期示例图组、物候对照

## 文件结构

```text
index.html                        入口页面
national/index.html               备用入口
national/app.js                   前端逻辑
national/leaflet/                 本地化 Leaflet
national/geo/                     行政区划边界（天地图公开边界）
national/geo_index.json           下钻索引与邻接关系（不含解译内容）
national/national_kb.json         合成示例解译记录
national/phenology_national.json  合成示例物候
national/images/demo_*.png        程序生成的占位示例图
data/demo_data.json               旧版安徽演示数据（合成示例）
docs/schema.md                    字段说明
```

行政区划边界来自天地图公开数据；除此之外，示例内容均为合成数据。

## 安全说明

GitHub Pages 是静态托管，**没有登录、验证码或访问控制**。不要将真实解译数据、真实截图或真实物候表放入本仓库；任何放入公开仓库的文件都可被直接下载，即使从页面中删除也会留在 Git 历史中。
