import {execFileSync,execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {generateKeyPairSync,sign,randomUUID,X509Certificate} from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
const root=mkdtempSync(tmpdir()+'/peer-')
const path=n=>root+'/'+n
const script=fileURLToPath(new URL('./nsat-peer.mjs',import.meta.url))
const run=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,[script,path('cfg'),...args])).stdout)
const write=(n,obj)=>writeFileSync(path(n),JSON.stringify(obj))
const {privateKey,publicKey}=generateKeyPairSync('ed25519')
function seal(n,obj){
 const payload=JSON.stringify(obj)
 write(n,{payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')})
}
const network='NSAT Mainnet ; October 2026 ; bc3098829fffc717'
const g=x=>'G'+x.repeat(55)
import {governor} from './nsat-world.mjs'
let mode=governor(null,.5,.2)
assert.equal(mode.mode,'full')
mode=governor(mode,.01,.2)
assert.equal(mode.mode,'pause')
for(let i=0;i<9;i++)mode=governor(mode,.5,.2)
assert.equal(mode.mode,'full')
assert.equal(governor(mode,.5,.1,'light').mode,'light')
let worker,second,city,block=false
const server=http.createServer(async(req,res)=>{
 if(req.url==='/api/chat'&&!block){
  let raw='';for await(const chunk of req)raw+=chunk
  const messages=JSON.parse(raw).messages
  if(messages[1].content.startsWith('Shipment'))return res.end(JSON.stringify({message:{content:messages[0].content.includes('single line')?messages[1].content:'missing'}}))
 }
 return block&&req.url==="/api/chat"?undefined:res.end(JSON.stringify(req.url==='/api/chat'?{message:{content:'fixture'}}:
 req.url==='/api/v1/network/status'?{network,gateway:'ok'}:{balance128:'99999',seqnum:'1'}))})
try{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
 const port=server.address().port
 execFileSync('openssl',['req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-out',path('cert'),'-keyout',path('key')],{stdio:'ignore'})
 const cert=readFileSync(path('cert'))
 const peer={backup:true,council:true,account:g('B'),id:new X509Certificate(cert).fingerprint256}
 execFileSync('openssl',['req','-newkey','rsa:2048','-nodes','-x509','-days','1','-subj','/CN=node','-addext','subjectAltName=IP:127.0.0.1','-out',path('node'),'-keyout',path('nodekey')],{stdio:'ignore'})
 const free=http.createServer()
 await new Promise(resolve=>free.listen(0,'127.0.0.1',resolve))
 const target=free.address().port
 free.close()
 const cfg={owner:g('C'),account:g('A'),db:path('db'),gateway:'http://127.0.0.1:'+port,ollamaPort:port,model:'mock',
  cert:path('node'),key:path('nodekey'),ca:path('cert'),peers:[peer],port:target,offers:{review:'50'},maxJob:'100',maxFee:'5',statement:path('statement'),verifierPublicKey:path('pub')}
 write('cfg',cfg)
 writeFileSync(path('pub'),publicKey.export({type:'spki',format:'pem'}))
 const statement={network,account:cfg.account,asset:'NSAT',balance:'99999',sequence:'1',kind:'account-v1',complete:true,timeMs:Date.now(),totalDebits:'0'}
 seal('statement',statement)
 assert.equal((await run('audit')).available,'0')
 worker=spawn(process.execPath,[script,path('cfg'),'serve'],{stdio:'inherit'})
 const j=randomUUID()
 const call=()=>new Promise((resolve,reject)=>{
   const req=https.request({host:'127.0.0.1',port:target,method:'POST',cert,key:readFileSync(path('key')),ca:readFileSync(path('node')),agent:false},res=>{
    let data='';res.on('data',b=>data+=b);res.on('end',()=>resolve(JSON.parse(data)))
   })
   req.on('error',reject)
   req.end(JSON.stringify({j,op:'submit',account:peer.account,to:cfg.account,asset:'NSAT',price:'50',skill:'review',body:'sample'}))
 })
 for(let i=0;i<40;i++){
  await sleep(150)
  try{if((await call()).result==='fixture')break}catch(e){if(e.code!=='ECONNREFUSED')throw e}
 }
 const invoice=await run('invoice',j)
 const receipt={...invoice,network,kind:'job-payment-v1',success:true,final:true,tx:'a'.repeat(64),fee:'1'}
 write('receipt',receipt)
 await assert.rejects(run('settle',path('receipt'),j))
 seal('receipt',{...receipt,from:cfg.owner})
 await assert.rejects(run('settle',path('receipt'),j))
 seal('receipt',receipt)
 await run('settle',path('receipt'),j)
 await assert.rejects(run('settle',path('receipt'),j))
 assert.equal((await run('audit')).available,'50')
 seal('statement',{...statement,totalDebits:'21'})
 assert.equal((await run('audit')).available,'29')
 assert.equal((await run('prices')).prices.review.low,'50')
 write('cfg',{...cfg,peers:[],directory:path('list'),directoryPublicKey:path('pub'),directoryHosts:['example.org']})
 const directory={kind:'peer-directory-v1',network,asset:'NSAT',expires:Date.now()+10000,peers:[{...peer,url:'https://example.org/'}]}
 seal('list',directory)
 assert.equal((await run('status')).reputation.length,1)
 seal('list',{...directory,expires:0})
 await assert.rejects(run('status'))
 seal('list',{...directory,peers:[{...peer,url:'https://other.example.org/'}]})
 await assert.rejects(run('status'))
 const other=http.createServer()
 await new Promise(resolve=>other.listen(0,'127.0.0.1',resolve))
 peer.url='https://127.0.0.1:'+other.address().port+'/'
 peer.auto=true
 const port2=other.address().port
 other.close()
 write('cfg',cfg)
 write('other',{...cfg,port:port2,account:peer.account,db:path('otherdb'),cert:path('cert'),key:path('key'),ca:path('node'),
  peers:[{backup:true,council:true,url:'https://127.0.0.1:'+target+'/',id:new X509Certificate(readFileSync(path('node'))).fingerprint256,account:cfg.account}],offers:{review:'20'}})
 second=spawn(process.execPath,[script,path('other'),'serve'],{stdio:'inherit'})
 for(let i=0;i<30;i++){await sleep(100);if((await run('market'))[0].offers)break}
 writeFileSync(path('text'),'sample')
 const hire=()=>promisify(execFile)(process.execPath,[script,path('cfg'),'route','review','20',path('text')])
 const messages=await Promise.allSettled([hire(),hire()])
 assert.equal(messages.filter(m=>m.status==='fulfilled').length,1)
 const state=await run('status')
 assert.equal(state.budget.available,'4')
 const outgoing=state.jobs.find(x=>x.dir==='out')
 for(let i=0;i<30;i++){
   if((await run('result',outgoing.j)).state==='delivered')break
   await sleep(130);await run('sync',outgoing.j)
 }
 await run('world','dispute',outgoing.j,'inspect')
 await assert.rejects(run('prepare-payment',outgoing.j))
 await run('world','resolve',outgoing.j,'ok')
 const intent=await run('prepare-payment',outgoing.j)
 assert.equal(intent.from,cfg.account)
 assert.equal(intent.submitted,false)
 await assert.rejects(run('prepare-payment',outgoing.j))
 await assert.rejects(run('reject',outgoing.j))
 seal('statement',statement)
 await assert.rejects(run('audit'))
 seal('statement',{...statement,timeMs:0,totalDebits:'21'})
 await assert.rejects(run('audit'))
 const otherRun=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,[script,path('other'),'world',...args])).stdout)
 const primary=new X509Certificate(readFileSync(path('node'))).fingerprint256
 await run('world','publish','lesson','hello')
 assert.equal((await otherRun('read',primary))[0].v,'hello')
 await run('world','vote','review')
 assert.equal((await otherRun('vote','review',primary)).priority,'review')
 const lesson=await run('world','experiment','review')
 assert.equal(lesson.selected,1)
 const tmp=http.createServer()
 await new Promise(resolve=>tmp.listen(0,'127.0.0.1',resolve))
 const uiPort=tmp.address().port
 tmp.close()
 city=spawn(process.execPath,[fileURLToPath(new URL('./nsat-city.mjs',import.meta.url)),path('cfg'),String(uiPort)],{stdio:'inherit'})
 await sleep(500)
 const snapshot=await (await fetch('http://127.0.0.1:'+uiPort+'/state')).json()
 assert.equal(snapshot.earned,'50')
 assert.equal(snapshot.lab.length,2)
 assert.equal(snapshot.civic.find(x=>x.k==='policy').v,'review')
 assert(!JSON.stringify(snapshot).includes('fixture'))
 block=true
 const mirrored=await run('world','mirror',peer.id,'review','sample')
 for(let i=0;i<100;i++){
  if((await run('world','lookup',mirrored.j)).state==='working')break
  await sleep(150)
 }
 assert.equal((await run('world','lookup',mirrored.j)).state,'working')
 const died=new Promise(resolve=>worker.once('exit',resolve))
 worker.kill('SIGKILL')
 await died
 block=false
 for(let i=0;i<130;i++){
   if((await otherRun('lookup',mirrored.j)).state==='done')break
   await sleep(200)
 }
 assert.equal((await otherRun('lookup',mirrored.j)).result,'fixture')
 console.log('PASS primary process killed during inference; standby completed job',mirrored.j)
 console.log('PASS mTLS job, duplicate delivery, deposits, unsigned/owner receipts, settlement, replay, debits, rollback, expiry, concurrent routing, fee reservation and intent replay, service prices and directory')
}finally{city?.kill();worker?.kill();second?.kill();server.close();rmSync(root,{recursive:true,force:true})}
