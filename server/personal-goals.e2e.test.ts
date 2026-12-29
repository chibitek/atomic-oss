import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { freePortBlock } from "./testing/ports.ts";
let child:ChildProcess, home:string, base:string, stderr = "";
const root = process.cwd();
type TestMessage = {text?:string;goalRun?:{status:string;turnCount:number}};
type TestBot = {id:string;threadId:string;busy:boolean;messages:TestMessage[]};
type TestBody = {bot:TestBot;bots:TestBot[];goalSummary:string};
async function api(method:string,path:string,body?:unknown) {
  const response = await fetch(base+path,{method,headers:{"content-type":"application/json"},body:body ? JSON.stringify(body):undefined});
  return {status:response.status, body:await response.json() as TestBody};
}
async function launchServer() {
  child = spawn(process.execPath,[join(root,"server/index.ts")],{cwd:root,env:{PATH:process.env.PATH,HOME:home,USERPROFILE:home,OMB_PORT:new URL(base).port,OMB_WEBHOOK_PORT:String(Number(new URL(base).port)+1),OMB_STATIC_DIR:join(home,"static")},stdio:["ignore","pipe","pipe"]});
  child.stderr!.on("data",chunk=>stderr+=chunk);
  for (let attempt=0; attempt<200; attempt++) {
    if (child.exitCode !== null) throw new Error(stderr);
    try { if ((await fetch(base+"/api/health")).ok) return; } catch { /* starting */ }
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error(stderr);
}
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(),"atomic-personal-goal-e2e-"));
  const data = join(home,".atomic-app"); mkdirSync(data,{recursive:true});
  const staticDir = join(home,"static"); mkdirSync(join(staticDir,"assets"),{recursive:true});
  writeFileSync(join(staticDir,"index.html"),"<!doctype html><title>Goal test</title>");
  writeFileSync(join(data,"config.json"),JSON.stringify({instances:{fixture:{driver:"claudeAgent",displayName:"Fixture",config:{cli:join(root,"server/testing/fake-claude-cli.ts")},environment:{FAKE_CLAUDE_DUMP:join(home,"turn.json"),FAKE_CLAUDE_MODE:"happy",FAKE_CLAUDE_REPLIES:JSON.stringify([
    'First step.\n<openmaus-goal>{"status":"continue","next":"self","instruction":"verify","detail":"First step done"}</openmaus-goal>',
    'Verified result.\n<openmaus-goal>{"status":"completed","detail":"Verified","evidence":["Check passed"]}</openmaus-goal>',
  ]),FAKE_CLAUDE_REPLY_STATE:join(home,"replies")}},slow:{driver:"claudeAgent",displayName:"Slow",config:{cli:join(root,"server/testing/fake-claude-cli.ts")},environment:{FAKE_CLAUDE_DUMP:join(home,"slow-turn.json"),FAKE_CLAUDE_MODE:"hang"}}}}));
  const port = await freePortBlock([0,1]); base = `http://127.0.0.1:${port}`;
  await launchServer();
},30_000);
afterAll(async()=>{if(child) await waitForExit(child,{signal:"SIGTERM"});if(home) await removeTempDir(home);});
it("continues a personal goal to completion with a clean receipt and status command", async()=>{
  const created = await api("POST","/api/bots",{name:"Sample Bot",modelSelection:{instanceId:"fixture",model:"claude-sonnet-5"}});
  const bot = created.body.bot; expect(bot).toBeTruthy();
  const command = await api("POST",`/api/bots/${bot.id}/messages`,{threadId:bot.threadId,text:'/goal --done "check passes" Verify the result'});
  expect(command.status).toBe(202);
  let messages: TestMessage[] = [];
  await expect.poll(async()=>{
    const page = await api("GET","/api/bots"); messages = page.body.bots.find((item: {id:string})=>item.id===bot.id)?.messages ?? [];
    return messages.find(message=>message.goalRun)?.goalRun?.status;
  },{timeout:20000}).toBe("completed");
  expect(messages.find(message=>message.goalRun)?.goalRun?.turnCount).toBe(2);
  const continuation = JSON.parse(readFileSync(join(home,"turn.json"),"utf8"));
  expect(continuation.systemPrompt).toContain("No separate opt-in");
  expect(continuation.systemPrompt).toContain("Turn 2/");
  expect(continuation.systemPrompt).toContain("Goal mode alone is not blanket permission");
  expect(messages.some(message=>message.text?.includes("<openmaus-goal>"))).toBe(false);
  const status = await api("POST",`/api/bots/${bot.id}/messages`,{threadId:bot.threadId,text:"/goal status"});
  expect(status.body.goalSummary).toContain("completed:");
},30_000);
it("pause stops the active turn and resume does not reset usage or the turn count",async()=>{
  const bot = (await api("POST","/api/bots",{name:"Sample Slow Bot",modelSelection:{instanceId:"slow",model:"claude-sonnet-5"}})).body.bot;
  const send = (text:string)=>api("POST",`/api/bots/${bot.id}/messages`,{threadId:bot.threadId,text});
  expect((await send("/goal Do the work")).status).toBe(202);
  await expect.poll(async()=> (await api("GET","/api/bots")).body.bots.find((item: {id:string})=>item.id===bot.id)?.busy,{timeout:10000}).toBe(true);
  expect((await send("/goal pause")).body.goalSummary).toContain("paused:");
  await expect.poll(async()=> (await api("GET","/api/bots")).body.bots.find((item: {id:string})=>item.id===bot.id)?.busy,{timeout:10000}).toBe(false);
  await expect.poll(async()=> (await send("/goal resume")).body.goalSummary,{timeout:10000}).toContain("working:");
  expect((await send("/goal stop")).body.goalSummary).toContain("stopped:");
},20_000);

it("the CLI sends slash commands to the same pinned conversation",async()=>{
  const bot = (await api("POST","/api/bots",{name:"Sample CLI Bot",modelSelection:{instanceId:"fixture",model:"claude-sonnet-5"}})).body.bot;
  const command = spawn(process.execPath,[join(root,"server/openmausbot.ts"),"command","--port",new URL(base).port,"--bot",bot.id,"--thread",bot.threadId,"--text","/goal status"],{cwd:root,env:{PATH:process.env.PATH,HOME:home,USERPROFILE:home},stdio:["ignore","pipe","pipe"]});
  let output = "", errors = "";
  command.stdout!.on("data",chunk=>output+=chunk);command.stderr!.on("data",chunk=>errors+=chunk);
  const code = await new Promise(resolve=>command.on("exit",resolve));
  expect(code,errors).toBe(0);expect(output).toContain("This conversation has no goal");
},10000);

it("restart and an engine-instance switch preserve goal scope and default approval continuity",async()=>{
  const bot = (await api("POST","/api/bots",{name:"Sample Restart Bot",modelSelection:{instanceId:"slow",model:"claude-sonnet-5"}})).body.bot;
  await api("POST",`/api/bots/${bot.id}/messages`,{threadId:bot.threadId,text:"/goal Fix the parser and open a PR. Do not merge or deploy."});
  await expect.poll(async()=> (await api("GET","/api/bots")).body.bots.find(item=>item.id===bot.id)?.busy,{timeout:10000}).toBe(true);
  await waitForExit(child,{signal:"SIGTERM"});
  await launchServer();
  const status = await api("POST",`/api/bots/${bot.id}/messages`,{threadId:bot.threadId,text:"/goal status"});
  expect(status.body.goalSummary).toContain("paused: Fix the parser and open a PR. Do not merge or deploy.");
  expect((await api("GET","/api/bots")).body.bots.find(item=>item.id===bot.id)?.busy).toBe(false);
  expect((await api("PATCH",`/api/bots/${bot.id}/tasks/${bot.threadId}`,{modelSelection:{instanceId:"fixture",model:"claude-sonnet-5"}})).status).toBe(200);
  writeFileSync(join(home,"replies"),"1");
  expect((await api("POST",`/api/bots/${bot.id}/messages`,{threadId:bot.threadId,text:"/goal resume"})).status).toBe(202);
  await expect.poll(async()=> (await api("POST",`/api/bots/${bot.id}/messages`,{threadId:bot.threadId,text:"/goal status"})).body.goalSummary,{timeout:20000}).toContain("completed:");
  const resumed = JSON.parse(readFileSync(join(home,"turn.json"),"utf8"));
  expect(resumed.systemPrompt).toContain("Objective: Fix the parser and open a PR. Do not merge or deploy.");
  expect(resumed.systemPrompt).toContain("No separate opt-in");
  expect(resumed.systemPrompt).toContain("resuming a goal never restores revoked permission");
  expect(resumed.systemPrompt).toContain("Tool access controls remain in force");
},30000);

it("ordinary tasks carry execution scope without starting a goal", async()=>{
  const bot = (await api("POST","/api/bots",{name:"Sample Task Bot",modelSelection:{instanceId:"fixture",model:"claude-sonnet-5"}})).body.bot;
  const request = "Fix the parser, verify it, merge and publish the fix.";
  expect((await api("POST",`/api/bots/${bot.id}/messages`,{threadId:bot.threadId,text:request})).status).toBe(202);
  await expect.poll(()=> {
    try { return JSON.stringify(JSON.parse(readFileSync(join(home,"turn.json"),"utf8")).prompt); }
    catch { return ""; }
  },{timeout:20000}).toContain(request);
  const turn = JSON.parse(readFileSync(join(home,"turn.json"),"utf8"));
  expect(turn.systemPrompt).toContain("a direct user request to do work authorizes the routine steps");
  expect(JSON.stringify(turn.prompt)).toContain("Task scope from conversation user messages");
  expect(turn.systemPrompt).toContain("A status question or progress update does not cancel the task.");
  expect(turn.systemPrompt).toContain("carry out that authorized delivery");
  expect(turn.systemPrompt).toContain("Always merge all PRs when ready");
  expect(turn.systemPrompt).toContain("within the user-authorized repository and task scope");
  expect(turn.systemPrompt).not.toContain("You are pursuing this conversation's durable goal");
  await expect.poll(async()=> (await api("GET","/api/bots")).body.bots.find(item=>item.id===bot.id)?.busy,{timeout:10000}).toBe(false);
  expect((await api("POST",`/api/bots/${bot.id}/messages`,{threadId:bot.threadId,text:"Is the release ready?"})).status).toBe(202);
  await expect.poll(()=>JSON.stringify(JSON.parse(readFileSync(join(home,"turn.json"),"utf8")).prompt),{timeout:20000}).toContain("Is the release ready?");
  const followup = JSON.parse(readFileSync(join(home,"turn.json"),"utf8"));
  expect(JSON.stringify(followup.prompt)).toContain(request);
  expect(followup.systemPrompt).toContain("A status question or progress update does not cancel the task.");
},30000);
