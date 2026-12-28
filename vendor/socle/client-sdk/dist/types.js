export const SOCLE_COMPONENT_PACKAGES_DDL = `CREATE TABLE IF NOT EXISTS socle_component_packages (
  name TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  spec_version TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  manifests_json TEXT NOT NULL,
  installed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);`;
export class SocleClientError extends Error {
    code;
    status;
    constructor(code, message, status = 400) {
        super(message);
        this.name = 'SocleClientError';
        this.code = code;
        this.status = status;
    }
}
//# sourceMappingURL=types.js.map