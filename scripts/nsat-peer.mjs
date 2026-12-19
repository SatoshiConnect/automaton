import {world,adapt} from './nsat-world.mjs'
// Opt-in peer worker. No shell, private wallet keys, agent plugins or cloud fallback.
import {createPublicKey,verify} from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import { X509Certificate, randomUUID, createHash } from 'node:crypto'
import {DatabaseSync as Database} from 'node:sqlite'

process.umask(0o077)
const [,,file,cmd,...args] = process.argv
const c = JSON.parse(fs.readFileSync(file,'utf8'))
function check(ok){ if(!ok) throw Error('Invalid input, identity, budget or job state') }
function units(v){
  check(typeof v==='string' && /^[1-9][0-9]{0,38}$/.test(v) && BigInt(v)<2n**128n)
  return BigInt(v)
}
const tls={cert:fs.readFileSync(c.cert), key:fs.readFileSync(c.key), ca:fs.readFileSync(c.ca),rejectUnauthorized:true}
const id=new X509Certificate(tls.cert).fingerprint256
if(c.directory){
  const {payload,signature}=JSON.parse(fs.readFileSync(c.directory,'utf8'))
  const key=createPublicKey(fs.readFileSync(c.directoryPublicKey))
  check(key.asymmetricKeyType==='ed25519' && verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64')))
  const list=JSON.parse(payload)
  check(list.kind==='peer-directory-v1' && list.asset==='NSAT' && list.network==='NSAT Mainnet ; October 2026 ; bc3098829fffc717')
  check(Number.isSafeInteger(list.expires) && Date.now()<list.expires && list.expires<=Date.now()+86400000)
  check(Array.isArray(list.peers) && list.peers.length<=64)
  for(const p of list.peers){
    if(p.id===id || c.peers.some(x=>x.id===p.id))continue
    const u=new URL(p.url)
    check(u.protocol==='https:' && u.pathname==='/' && !u.search && !u.hash && !u.username && !u.password)
    check(c.directoryHosts.includes(u.host) && /^([A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(p.id))
    c.peers.push({id:p.id,account:p.account,url:u.href,auto:false,until:list.expires})
  }
}
const peers=new Map(c.peers.map(p=>[p.id,p]))
const accounts=[c.owner,c.account,...c.peers.map(p=>p.account)]
check(accounts.every(a=>/^G[A-Z2-7]{55}$/.test(a)) && new Set(accounts).size===accounts.length)
check(!peers.has(id) && peers.size===c.peers.length)
const db=new Database(c.db)
db.exec('PRAGMA busy_timeout = 5000')
db.exec(`
CREATE TABLE IF NOT EXISTS identity(id TEXT PRIMARY KEY,account TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS jobs(j TEXT PRIMARY KEY,dir TEXT,peer TEXT,account TEXT,skill TEXT,price TEXT,body TEXT,result TEXT,state TEXT,tx TEXT UNIQUE);
`)
function rows(){return db.prepare('SELECT * FROM jobs ORDER BY rowid').all()}
function job(j){return db.prepare('SELECT * FROM jobs WHERE j=?').get(j)}
function atomic(fn){
  db.exec('BEGIN IMMEDIATE')
  try{const result=fn();db.exec('COMMIT');return result}
  catch(err){db.exec('ROLLBACK');throw err}
}
atomic(()=>{
  if(!db.prepare('SELECT 1 FROM identity').get()) db.prepare('INSERT INTO identity VALUES(?,?)').run(id,c.account)
  check(db.prepare('SELECT 1 FROM identity WHERE id=? AND account=?').get(id,c.account))
})
const network='NSAT Mainnet ; October 2026 ; bc3098829fffc717'
db.exec('CREATE TABLE IF NOT EXISTS proofs(tx TEXT PRIMARY KEY,j TEXT UNIQUE, envelope TEXT NOT NULL)')
function signed(envelope){
  const key=createPublicKey(fs.readFileSync(c.verifierPublicKey))
  check(key.asymmetricKeyType==='ed25519' && typeof envelope.payload==='string')
  check(verify(null,Buffer.from(envelope.payload),key,Buffer.from(envelope.signature,'base64')))
  return JSON.parse(envelope.payload)
}
function proof(x,envelope){
  const r=signed(envelope)
  const [from,to]=x.dir==='in'?[x.account,c.account]:[c.account,x.account]
  check(r.network===network && r.asset==='NSAT' && r.final===true && r.success===true &&
    r.kind==='job-payment-v1' && r.job===x.j && r.from===from && r.to===to &&
    from!==c.owner && to!==c.owner && r.units===x.price && typeof r.tx==='string' &&
    /^[a-f0-9]{64}$/.test(r.tx) && r.resultHash===createHash('sha256').update(x.result).digest('hex'))
  if(r.fee!=='0')units(r.fee)
  return r
}
let liquid=0n, debits=0n, validUntil=0
async function reconcile(){
  const base=c.gateway||'http://127.0.0.1:8787'
  check(/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(base))
  async function get(path){
    const r=await fetch(base+'/api/v1/'+path,{redirect:'error',signal:AbortSignal.timeout(8000)})
    check(r.ok)
    return r.json()
  }
  const status=await get('network/status')
  check(status.gateway==='ok' && status.network===network)
  const account=await get('account?acc='+c.account)
  check(account.status!=='not_found')
  const view=signed(JSON.parse(fs.readFileSync(c.statement,'utf8')))
  check(view.kind==='account-v1' && view.network===network && view.asset==='NSAT' &&
    view.account===c.account && view.balance===account.balance128 && view.complete===true &&
    account.seqnum!=null && view.sequence===String(account.seqnum) &&
    Number.isSafeInteger(view.timeMs) && Math.abs(Date.now()-view.timeMs)<60000)
  debits=view.totalDebits==='0'?0n:units(view.totalDebits)
  check(typeof view.sequence==='string' && /^\d+$/.test(view.sequence))
  db.exec('CREATE TABLE IF NOT EXISTS watermark(account TEXT PRIMARY KEY,seq TEXT,debit TEXT)')
  atomic(()=>{
    const last=db.prepare('SELECT * FROM watermark WHERE account=?').get(c.account)
    check(!last || (BigInt(view.sequence)>=BigInt(last.seq) && debits>=BigInt(last.debit)))
    db.prepare('INSERT OR REPLACE INTO watermark VALUES(?,?,?)').run(c.account,view.sequence,String(debits))
  })
  validUntil=view.timeMs+60000
  liquid=units(account.balance128)
}
function budget(){
  let earned=0n, spent=0n, held=0n
  for(const x of rows()){
    if(x.state==='paid'){
      const saved=db.prepare('SELECT envelope FROM proofs WHERE j=? AND tx=?').get(x.j,x.tx)
      check(saved)
      const r=proof(x,JSON.parse(saved.envelope))
      check(r.tx===x.tx)
      if(x.dir==='in')earned+=units(x.price)
      else spent+=BigInt(r.fee)
    }
    if(x.dir==='out') {
      if(x.state==='paid') spent+=units(x.price)
      else if(x.state!=='rejected') held+=units(x.price)+units(c.maxFee)
    }
  }
  if(debits>spent)spent=debits
  const net=earned-spent
  const remaining=(net<liquid?net:liquid)-held
  return {earned:String(earned),spent:String(spent),held:String(held),available:String(remaining>0n?remaining:0n)}
}
const skills=['summarize','translate-th','review']
function add(x,dir,p){
  check(typeof x.j==='string' && /^[a-f0-9-]{36}$/.test(x.j) && skills.includes(x.skill))
  check(typeof x.body==='string' && x.body.length>0 && x.body.length<=8000)
  const cost=units(x.price)
  if(dir==='in'){
    check(x.price===c.offers[x.skill] && rows().filter(y=>y.dir==='in' && ['queued','running'].includes(y.state)).length<8)
  }else check(Date.now()<validUntil && cost<=units(c.maxJob) && cost+units(c.maxFee)<=BigInt(budget().available))
  db.prepare("INSERT INTO jobs VALUES(?,?,?,?,?,?,?,NULL,'queued',NULL)").run(x.j,dir,p.id,p.account,x.skill,x.price,x.body)
}
async function read(stream){
  let body=''
  stream.setEncoding('utf8')
  for await(const part of stream){body+=part;check(body.length<100000)}
  return JSON.parse(body)
}
function send(p,msg){
  check(!p.until || p.until>Date.now())
  const u=new URL(p.url)
  check(u.protocol==='https:' && !u.username && !u.password)
  return new Promise((resolve,reject)=>{
    const req=https.request(u,{...tls,method:'POST',agent:false,signal:AbortSignal.timeout(15000),
      checkServerIdentity:(host,cert)=>cert.fingerprint256===p.id?undefined:Error('Wrong peer')},
      res=>read(res).then(resolve,reject))
    req.on('error',reject)
    req.end(JSON.stringify({...msg,account:c.account,to:p.account,asset:'NSAT'}))
  })
}
const city=world(db,c,peers,send,atomic,id)
function incoming(p,m){
  check(p && (!p.until || p.until>Date.now()) && m.asset==='NSAT' && m.account===p.account && m.to===c.account)
  if(['vote','library','replica','mirror-state'].includes(m.op))return city.receive(p,m)
  if(m.op==='invoice'){
    const x=job(m.j)
    check(x?.dir==='in' && x.peer===p.id && x.account===p.account && x.state==='delivered')
    return {asset:'NSAT',from:p.account,to:c.account,units:x.price,job:x.j,
      resultHash:createHash('sha256').update(x.result).digest('hex'),submitted:false}
  }
  if(m.op==='offers')return {offers:c.offers,account:c.account}
  check(m.op==='submit')
  let x=job(m.j)
  if(!x){add(m,'in',p);x=job(m.j)}
  check(x.dir==='in' && x.peer===p.id && x.account===p.account && x.skill===m.skill && x.price===m.price && x.body===m.body)
  return {j:x.j,state:x.state,result:x.result}
}
async function work(workerId){
  const x=atomic(()=>{
    check(db.prepare('SELECT instance FROM worker WHERE id=1').get()?.instance===workerId)
    const row=db.prepare("SELECT * FROM jobs WHERE dir='in' AND state='queued' ORDER BY (skill=?) DESC,rowid LIMIT 1").get(city.priority())
    if(row)db.prepare("UPDATE jobs SET state='running' WHERE j=?").run(row.j)
    return row
  })
  if(!x)return
  try{
    check(peers.get(x.peer)?.account===x.account)
    const answer=await city.infer(x.skill,x.body)
    db.prepare("UPDATE jobs SET state='delivered',result=? WHERE j=? AND state='running' AND EXISTS(SELECT 1 FROM worker WHERE instance=?)").run(answer,x.j,workerId)
  }catch{db.prepare("UPDATE jobs SET state='failed' WHERE j=? AND state='running' AND EXISTS(SELECT 1 FROM worker WHERE instance=?)").run(x.j,workerId)}
}

async function sync(j){
  const x=job(j), p=peers.get(x?.peer)
  check(x?.dir==='out' && p?.account===x.account && x.state==='queued')
  const r=await send(p,{op:'submit',j,skill:x.skill,price:x.price,body:x.body})
  check(r.j===j)
  if(r.state==='delivered'){
    check(typeof r.result==='string' && r.result.trim() && r.result.length<=16000)
    db.prepare("UPDATE jobs SET state='delivered',result=? WHERE j=? AND state='queued'").run(r.result,j)
  }
  return r
}
const print=x=>console.log(JSON.stringify(x,null,2))
const [a,b,d,e]=args
switch(cmd){
case 'world':print(a==='experiment'?await city.experiment(b):await city.command(args));break
case 'prices': {
  const prices={}
  for(const skill of skills){
    const sales=rows().filter(x=>x.dir==='in' && x.state==='paid' && x.skill===skill)
    const amounts=sales.map(x=>{
      const row=db.prepare('SELECT envelope FROM proofs WHERE j=? AND tx=?').get(x.j,x.tx)
      check(row && proof(x,JSON.parse(row.envelope)).tx===x.tx)
      return units(x.price)
    }).sort((a,b)=>a===b?0:a<b?-1:1)
    prices[skill]={jobs:amounts.length,buyers:new Set(sales.map(x=>x.account)).size,
      low:amounts[0]?.toString()??null,high:amounts.at(-1)?.toString()??null}
  }
  print({asset:'NSAT',scope:'local completed services only',prices,exchangeRate:null})
  break
}
case 'profile':
  print({id,account:c.account,asset:'NSAT',offers:c.offers,network})
  break
case 'audit': {
  await reconcile()
  const stats=budget()
  print({account:c.account,asset:'NSAT',network,liquid:String(liquid),...stats,
    unallocated:String(liquid>BigInt(stats.available)?liquid-BigInt(stats.available):0n),
    marketPrice:null,signingEnabled:false})
  break
}
case 'serve': {
  const server=https.createServer({...tls,requestCert:true},async(req,res)=>{
    try{
      const p=peers.get(req.socket.getPeerCertificate().fingerprint256)
      check(p && req.method==='POST' && req.url==='/')
      const m=await read(req)
      res.end(JSON.stringify(atomic(()=>incoming(p,m))))
    }catch{res.writeHead(400);res.end('{}')}
  })
  server.requestTimeout=15000
  await new Promise((resolve,reject)=>{
    server.once('error',reject)
    server.listen(c.port,c.bind||'127.0.0.1',resolve)
  })
  const instance=randomUUID()
  db.exec('CREATE TABLE IF NOT EXISTS worker(id INTEGER PRIMARY KEY,instance TEXT,beat INTEGER,recovered INTEGER)')
  atomic(()=>{
    const last=db.prepare('SELECT * FROM worker WHERE id=1').get()
    check(!last||Date.now()-last.beat>30000)
    db.exec("UPDATE mirror SET state='ready' WHERE state='working'")
    const recovered=db.prepare("UPDATE jobs SET state='queued' WHERE dir='in' AND state='running'").run().changes
    db.prepare('INSERT OR REPLACE INTO worker VALUES(1,?,?,?)').run(instance,Date.now(),recovered)
  })
  setInterval(()=>{
    if(!db.prepare('UPDATE worker SET beat=? WHERE id=1 AND instance=?').run(Date.now(),instance).changes)process.exit(1)
  },5000)
  let offset=0
  async function poll(){
    try{
      const pending=db.prepare("SELECT j FROM jobs WHERE dir='out' AND state='queued' ORDER BY rowid").all()
      if(pending.length)await sync(pending[offset++%pending.length].j)
    }catch{/* Preserve holds when a peer is unreachable. */}
    setTimeout(poll,15000)
  }
  if(c.pollResults===true)void poll()
  let turns=0,nextExperiment=0,delay=1500
  const tick=async()=>{
    try{
      const capacity=adapt(db,c)
      delay=capacity.delay
      if(capacity.mode==='pause'){setTimeout(tick,delay);return}
      if(!((turns++%2===0)&&await city.step(instance))){
        if(capacity.mode==='full' && c.learn===true && Date.now()>nextExperiment && !db.prepare("SELECT 1 FROM jobs WHERE state='queued' AND dir='in'").get()){
          nextExperiment=Date.now()+3600000
          const skill=db.prepare("SELECT skill FROM lab GROUP BY skill ORDER BY max(at)").all()
          await city.experiment(skills.find(k=>!skill.some(x=>x.skill===k))||skill[0].skill)
        }else await work(instance)
      }
    }catch{console.error('Worker unavailable')}
    setTimeout(tick,Math.max(delay,Number(c.tickMs)||1500))
  }
  await tick()
  break
}
case 'route': {
  check(skills.includes(a))
  const limit=units(b)
  const history=rows().filter(x=>x.dir==='out' && x.skill===a && ['paid','rejected'].includes(x.state))
  const options=await Promise.all(c.peers.filter(p=>p.auto===true).map(async p=>{
    try{
      const offer=await send(p,{op:'offers'})
      const price=offer.offers[a]
      check(offer.account===p.account && units(price)<=limit)
      const recent=history.filter(x=>x.peer===p.id && x.account===p.account).slice(-30)
      const score=(1+recent.filter(x=>x.state==='paid').length)/(2+recent.length)
      return {p,price,score}
    }catch{return null}
  }))
  const pick=options.filter(Boolean).sort((x,y)=>y.score-x.score ||
    (BigInt(x.price)<BigInt(y.price)?-1:BigInt(x.price)>BigInt(y.price)?1:0))[0]
  check(pick)
  const x={j:randomUUID(),skill:a,price:pick.price,body:fs.readFileSync(d,'utf8')}
  await reconcile()
  atomic(()=>add(x,'out',pick.p))
  print({reserved:x.j,peer:pick.p.id,price:x.price})
  print(await sync(x.j))
  break
}
case 'market':
  print(await Promise.all(c.peers.map(async p=>{
    try{return {id:p.id,offers:(await send(p,{op:'offers'})).offers}}
    catch{return {id:p.id,offline:true}}
  })))
  break
case 'swarm': {
  // Each file is explicitly shared with one named peer. Reserve the whole batch or none.
  const batch=JSON.parse(fs.readFileSync(a,'utf8'))
  check(Array.isArray(batch) && batch.length>0 && batch.length<=8)
  const tasks=batch.map(t=>({j:randomUUID(),peer:t.peer,skill:t.skill,price:t.price,body:fs.readFileSync(t.file,'utf8')}))
  await reconcile()
  atomic(()=>{for(const task of tasks)add(task,'out',peers.get(task.peer))})
  print({reserved:tasks.map(t=>t.j)})
  print(await Promise.all(tasks.map(async t=>{
    try{return await sync(t.j)}catch{return {j:t.j,state:'retry-sync'}}
  })))
  break
}
case 'hire': {
  const x={j:randomUUID(),skill:b,price:d,body:fs.readFileSync(e,'utf8')}
  await reconcile()
  atomic(()=>add(x,'out',peers.get(a)))
  print({reserved:x.j})
  print(await sync(x.j))
  break
}
case 'sync':print(await sync(a));break
case 'result':print(job(a));break
case 'retry':
  check(db.prepare("UPDATE jobs SET state='queued' WHERE dir='in' AND state IN ('failed','running') AND j=?").run(a).changes===1)
  break
case 'reject':
  check(db.prepare("UPDATE jobs SET state='rejected' WHERE dir='out' AND state IN ('queued','delivered') AND j=?").run(a).changes===1)
  break
case 'prepare-payment': {
  await reconcile()
  const intent=atomic(()=>{
    const x=job(a)
    check(x?.dir==='out' && x.state==='delivered' && peers.get(x.peer)?.account===x.account)
    check(x.account!==c.owner && x.account!==c.account && units(x.price)<=units(c.maxJob))
    const stats=budget()
    const need=BigInt(stats.held)
    check(Date.now()<validUntil && need<=liquid && need+BigInt(stats.spent)<=BigInt(stats.earned))
    const hash=createHash('sha256').update(x.result).digest('hex')
    const out={network,asset:'NSAT',job:x.j,from:c.account,to:x.account,units:x.price,
      maxFee:c.maxFee,resultHash:hash,expires:validUntil,submitted:false}
    db.prepare("UPDATE jobs SET state='reserved-payment' WHERE j=?").run(a)
    return out
  })
  print(intent)
  break
}
case 'invoice': {
  const x=job(a)
  check(x?.state==='delivered')
  const [from,to]=x.dir==='in'?[x.account,c.account]:[c.account,x.account]
  print({asset:'NSAT',from,to,units:x.price,job:x.j,resultHash:createHash('sha256').update(x.result).digest('hex'),submitted:false})
  break
}
case 'settle': {
  const envelope=JSON.parse(fs.readFileSync(a,'utf8'))
  atomic(()=>{
    const x=job(b)
    check(x?.state==='delivered'||x?.state==='reserved-payment')
    const r=proof(x,envelope)
    db.prepare('INSERT INTO proofs VALUES(?,?,?)').run(r.tx,x.j,JSON.stringify(envelope))
    db.prepare("UPDATE jobs SET state='paid',tx=? WHERE j=?").run(r.tx,x.j)
  })
  print({recorded:b})
  break
}
case 'status':
  try{await reconcile()}catch{console.error('Live balance unavailable or zero. Hiring disabled.')}
  print({id,budget:budget(),jobs:rows().map(({j,dir,peer,skill,state,price})=>({j,dir,peer,skill,state,price})),
    reputation:c.peers.map(p=>{
      const history=rows().filter(x=>x.peer===p.id && x.dir==='out')
      return {id:p.id,paid:history.filter(x=>x.state==='paid').length,rejected:history.filter(x=>x.state==='rejected').length}
    })})
  break
default:throw Error('Expected serve, market, route, swarm, hire, sync, result, retry, reject, invoice, settle or status')
}
