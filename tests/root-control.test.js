import test from "node:test";
import assert from "node:assert/strict";
import { RootControl } from "../agent/root-control.js";

const make = () => new RootControl({ db:{}, checked:x=>x?.data, instabox:{assertAccess:async()=>{}}, isOwner:async()=>true, workspace:"/data/home/workspace" });

test("critical protected service restart is approval-gated", () => {
  const root=make();
  assert.equal(root.critical("service_restart",{service:"ssh"}),true);
  assert.equal(root.critical("service_restart",{service:"nginx"}),false);
  assert.equal(root.critical("install_packages",{packages:["git"]}),false);
});

test("unknown administrator actions are not accepted", async () => {
  await assert.rejects(()=>make().request({chatId:1,action:"arbitrary_shell",args:{reason:"test"}}),/Unsupported administrator operation/);
});
