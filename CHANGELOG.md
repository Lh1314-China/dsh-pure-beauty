# Changelog

## 0.1.4 — 2026-12-21

- 兼容 DSH 0.3.0-rc.4：`engines.dsh` 由 `>=0.2.0-rc.2 <0.3.0-0` 放宽为 `>=0.2.0-rc.2 <0.5.0`（旧上限把 0.3.0 预发布挡在门外，插件被 DSH 跳过、不加载）。重启后 `plugin_manager` 复核：0.1.4 已 enabled、无 `incompatible-version`、`pure-beauty` 行已注册。无功能代码改动。
- 发布卫生：删除内部安装账 `INSTALL.md`（含本机路径与私人称呼，不进包）；`files` 去掉 `test/` 与 `tools/`（发布包不再带测试与自检脚本）；README 补兼容说明。
