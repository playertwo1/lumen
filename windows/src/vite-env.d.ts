declare const __LUMEN_WINDOWS__: boolean;

declare module "virtual:i18n-scope/pill" {
  import type { Table } from "./i18n/runtime";
  const catalog: { strings: Table };
  export default catalog;
}

declare module "virtual:i18n-scope/lumen" {
  import type { Table } from "./i18n/runtime";
  const catalog: { strings: Table };
  export default catalog;
}

declare module "virtual:i18n-scope/island" {
  import type { Table } from "./i18n/runtime";
  const catalog: { strings: Table };
  export default catalog;
}

declare module "virtual:i18n-scope/settings" {
  import type { Table } from "./i18n/runtime";
  const catalog: { strings: Table };
  export default catalog;
}
