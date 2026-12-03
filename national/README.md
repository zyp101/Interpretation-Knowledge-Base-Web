# 全国主要农作物遥感解译知识库 · 公开展示目录

> 本目录中的解译记录、截图与物候均为**合成示例**，不是真实数据。

## 数据说明

- `national_kb.json`：9 条合成示例解译记录，字段结构与真实库一致，但全部内容为程序生成。
- `phenology_national.json`：与示例县对应的合成物候，36 旬阶段为演示用。
- `images/demo_*.png`：程序生成的占位示意图，不是卫星影像。
- `geo_index.json`、`geo/*.json`：行政区划边界、层级与邻接关系，来自天地图公开边界，不含解译内容。

真实数据不在此目录，也不在本公开仓库；保存于私有库 `zyp101/Interpretation-Knowledge-Base`。

## 文件说明

| 文件 | 说明 |
|---|---|
| `national_kb.json` | 合成示例解译记录 |
| `phenology_national.json` | 合成示例物候 |
| `geo_index.json` | 省市县层级、邻接表、边界框 |
| `geo/prov.json` / `city.json` / `county.json` | 天地图三级边界 |
| `images/demo_*.png` | 合成占位示例图 |
| `index.html` / `app.js` | 页面与逻辑 |

## 重新生成示例数据

在仓库根目录运行：

```bash
python make_demo_public_data.py
```

该脚本只生成合成数据，不会读取真实解译表。

## 地图补缺规则

点击县后：

1. 本县有示例数据 → 展示本县示例条目；
2. 本县无数据 → 按邻接表查找有示例数据的接边县，标注「参考非本县」；
3. 均无数据 → 显示「暂无数据」。

地图颜色：绿色=有示例数据，黄色=接边县有示例数据，灰色=无数据。
