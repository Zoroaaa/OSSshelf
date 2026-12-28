-- Socle 声明式组件包运行时安装记录：客户端管理页从注册中心安装的组件包（含对内置组件包的覆盖版本）。
-- 只存 manifest 元数据（JSON），不存任何模型输出、正文样本或密钥。
CREATE TABLE IF NOT EXISTS socle_component_packages (
  name TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  spec_version TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  manifests_json TEXT NOT NULL,
  installed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
