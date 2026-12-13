import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

const BROKER_PATH = "/usr/local/libexec/insforge-agent-root-broker.py";
const shellQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const ALLOWED = new Set(["status", "install_packages", "service_status", "service_restart", "disk_usage"]);
const CRITICAL_SERVICES = new Set(["ssh", "sshd", "network", "NetworkManager", "ufw", "firewalld", "iptables", "nftables", "systemd", "docker", "containerd"]);

export const ROOT_CONTROL_DECLARATIONS = [{
  name: "instabox_admin_action",
  description: "Request a structured administrator operation on the owner's InstaBox VM. Supported actions: status, install_packages, service_status, service_restart, disk_usage. Do not construct shell commands or ask for passwords. Critical operations require owner approval in Telegram and return an approval ID.",
  parametersJsonSchema: { type:"object", additionalProperties:false, properties:{
    action:{type:"string",enum:[...ALLOWED]},
    packages:{type:"array",items:{type:"string"},maxItems:20},
    service:{type:"string",maxLength:100},
    reason:{type:"string",maxLength:1000}
  }, required:["action","reason"] }
}];

export class RootControl {
  constructor({db, checked, instabox, isOwner, workspace}) { this.db=db; this.checked=checked; this.instabox=instabox; this.isOwner=isOwner; this.workspace=path.posix.resolve(workspace); }
  async assertOwner(chatId) { if (!(await this.isOwner(chatId))) throw new Error("Administrator controls are restricted to the linked Telegram owner."); await this.instabox.assertAccess(chatId); }
  critical(action,args) { return action === "service_restart" && CRITICAL_SERVICES.has(args.service); }
  async audit(chatId, action, args, outcome, reason="", resultSummary="", approvalId=null) {
    if (process.env.AGENT_ROOT_AUDIT_ENABLED === "false") return;
    try { await this.db.database.from("agent_root_audit").insert([{chat_id:String(chatId),action,args:args||{},reason:String(reason||"").slice(0,1000),outcome,result_summary:String(resultSummary||"").slice(0,1500),approval_id:approvalId}]); }
    catch (error) { console.error("Root administrator audit write failed:",String(error?.message||error).slice(0,300)); }
  }
  async broker(chatId, action, args={}, approved=false) {
    const request = JSON.stringify({action,...args,approved});
    const cmd = `printf %s ${shellQuote(request)} | sudo -n python3 ${shellQuote(BROKER_PATH)}`;
    const result = await this.instabox.exec(cmd,{timeoutMs:330000});
    let payload; try { payload=JSON.parse(result.stdout.trim().split("\n").at(-1)); } catch { throw new Error(result.stderr || result.stdout || "Root broker returned invalid output"); }
    if (!payload.success) throw new Error(payload.error || payload.stderr || `Privileged operation failed (${payload.exit_code ?? "unknown"})`);
    return payload;
  }
  async install(chatId) {
    await this.assertOwner(chatId);
    const source = await readFile(new URL("./root-broker/root_broker.py",import.meta.url),"utf8");
    const encoded=Buffer.from(source).toString("base64");
    const rootScript=`install -d -o root -g root -m 0755 /usr/local/libexec && base64 -d > ${shellQuote(BROKER_PATH)} && chown root:root ${shellQuote(BROKER_PATH)} && chmod 0755 ${shellQuote(BROKER_PATH)} && python3 ${shellQuote(BROKER_PATH)} <<<'{"action":"status"}'`;
    const command=`printf %s ${shellQuote(encoded)} | if [ "$(id -u)" -eq 0 ]; then sh -c ${shellQuote(rootScript)}; else sudo -n sh -c ${shellQuote(rootScript)}; fi`;
    const result=await this.instabox.runCommand({command,working_directory:this.workspace},chatId);
    if(!result.success) throw new Error(result.stderr||result.stdout||"Root broker installation failed; root/passwordless sudo may not be available");
    return {success:true,broker_path:BROKER_PATH,verification:result.stdout.slice(-1000)};
  }
  async request({chatId,action,args={}}) {
    await this.assertOwner(chatId);
    if(!ALLOWED.has(action)) throw new Error("Unsupported administrator operation.");
    if(action==="install_packages" && (!Array.isArray(args.packages)||!args.packages.length)) throw new Error("Provide package names.");
    if(["service_status","service_restart"].includes(action) && !args.service) throw new Error("Provide a service name.");
    const reason=String(args.reason||"").trim().slice(0,1000); if(!reason) throw new Error("A reason is required.");
    const normalized={}; if(args.packages) normalized.packages=args.packages; if(args.service) normalized.service=args.service;
    const critical=this.critical(action,normalized);
    if(critical) {
      const id=randomUUID();
      const rows=this.checked(await this.db.database.from("agent_root_approvals").insert([{id,chat_id:String(chatId),action,args:normalized,reason,status:"pending",expires_at:new Date(Date.now()+15*60_000).toISOString()}]).select("id,status,expires_at"),"Create critical administrator approval")||[];
      const approvalId=rows[0]?.id||id;
      await this.audit(chatId,action,normalized,"requested",reason,"Awaiting Telegram approval",approvalId);
      return {success:false,approval_required:true,approval_id:approvalId,status:"pending",expires_at:rows[0]?.expires_at,summary:`Critical operation ${action} requires your explicit Telegram approval.`};
    }
    try { const result=await this.broker(chatId,action,normalized); await this.audit(chatId,action,normalized,"executed",reason,JSON.stringify({success:result.success,exit_code:result.exit_code,packages:result.packages,service:result.service})); return result; }
    catch(error) { await this.audit(chatId,action,normalized,"failed",reason,String(error.message||error)); throw error; }
  }
  async list(chatId) { await this.assertOwner(chatId); return this.checked(await this.db.database.from("agent_root_approvals").select("id,action,args,reason,status,expires_at,created_at").eq("chat_id",String(chatId)).order("created_at",{ascending:false}).limit(15),"List root approvals")||[]; }
  async decide(chatId,id,approve) {
    await this.assertOwner(chatId);
    const rows=this.checked(await this.db.database.from("agent_root_approvals").select("*").eq("id",id).eq("chat_id",String(chatId)).limit(1),"Load root approval")||[];
    const row=rows[0]; if(!row) throw new Error("Approval not found."); if(row.status!=="pending") throw new Error(`Approval is already ${row.status}.`);
    if(new Date(row.expires_at).getTime()<Date.now()) { await this.db.database.from("agent_root_approvals").update({status:"expired",decided_at:new Date().toISOString()}).eq("id",id); throw new Error("Approval expired. Ask the agent to submit a new request."); }
    if(!approve) { await this.db.database.from("agent_root_approvals").update({status:"rejected",decided_at:new Date().toISOString()}).eq("id",id); await this.audit(chatId,row.action,row.args,"rejected",row.reason,"Owner rejected operation",id); return {status:"rejected",id}; }
    // Claim before execution to prevent double approval/replay.
    const claimed=this.checked(await this.db.database.from("agent_root_approvals").update({status:"executing",decided_at:new Date().toISOString()}).eq("id",id).eq("status","pending").select("id"),"Claim root approval")||[];
    if(!claimed.length) throw new Error("Approval was already processed by another request.");
    try { const result=await this.broker(chatId,row.action,row.args||{},true); await this.db.database.from("agent_root_approvals").update({status:"executed",result,executed_at:new Date().toISOString()}).eq("id",id); await this.audit(chatId,row.action,row.args,"executed",row.reason,"Owner-approved operation executed",id); return {status:"executed",id,result}; }
    catch(error) { await this.db.database.from("agent_root_approvals").update({status:"failed",result:{error:String(error.message||error).slice(0,1000)},executed_at:new Date().toISOString()}).eq("id",id); await this.audit(chatId,row.action,row.args,"failed",row.reason,String(error.message||error),id); throw error; }
  }
  async status(chatId) { await this.assertOwner(chatId); try { return await this.broker(chatId,"status"); } catch(error) { return {available:false,error:String(error.message||error).slice(0,500)}; } }
}
