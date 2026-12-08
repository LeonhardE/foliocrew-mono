const { compile } = require("./resource-library-helpers.cjs");
module.exports = compile("../lib/holdings-history.ts", {
  "./task-types": compile("../lib/task-types.ts"),
  "./holdings-facts": compile("../lib/holdings-facts.ts"),
});
