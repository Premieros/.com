/** Advisory checks for the POS, kitchen, and print pilot. */
const pilot = "^src/(features/pos/|features/inventory/(pages/KitchenDisplayPage\\.tsx|services/kitchen))";

module.exports = {
  forbidden: [
    {
      name: "pilot-import-cycle",
      severity: "warn",
      from: { path: pilot },
      to: { circular: true },
    },
    {
      name: "pilot-imports-page",
      severity: "warn",
      from: { path: pilot, pathNot: "/pages/" },
      to: { path: "^src/features/[^/]+/pages/" },
    },
    {
      name: "pilot-unresolved-import",
      severity: "warn",
      from: { path: pilot },
      to: { couldNotResolve: true },
    },
  ],
  options: {
    tsConfig: { fileName: "tsconfig.app.json" },
    doNotFollow: { path: "node_modules" },
  },
};
