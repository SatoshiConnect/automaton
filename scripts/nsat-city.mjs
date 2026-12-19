import http from 'node:http'
import fs from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {createHash,verify} from 'node:crypto'
const file=process.argv[2],port=Number(process.argv[3]||8791)
const page=fs.readFileSync(new URL('./nsat-city.html',import.meta.url))
function snapshot(){
 const c=JSON.parse(fs.readFileSync(file))
 const db=new DatabaseSync(c.db,{readOnly:true})
 try{
 const user=db.prepare('SELECT * FROM identity').get()
 if(user.account!==c.account||user.account===c.owner)throw Error()
 const key=fs.readFileSync(c.verifierPublicKey)
 let earned=0n,unverified=0
 const jobs=db.prepare('SELECT j,dir,skill,state,price,peer FROM jobs ORDER BY rowid DESC LIMIT 500').all()
 for(const x of db.prepare("SELECT jobs.*,proofs.envelope FROM jobs LEFT JOIN proofs USING(j,tx) WHERE state='paid' AND dir='in'").iterate()){
  try{
   const {payload,signature}=JSON.parse(x.envelope)
   if(!verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64')))throw Error()
   const r=JSON.parse(payload)
   if(r.job!==x.j||r.kind!=='job-payment-v1'||r.network!=='NSAT Mainnet ; October 2026 ; bc3098829fffc717'||r.asset!=='NSAT'||r.tx!==x.tx||r.final!==true||r.success!==true||r.to!==c.account||r.from!==x.account||r.from===c.owner||r.from===r.to||r.units!==x.price||!/^\d+$/.test(r.units)||r.resultHash!==createHash('sha256').update(x.result).digest('hex'))throw Error()
   earned+=BigInt(r.units)
  }catch{unverified++}
 }
 const worker=db.prepare("SELECT beat,recovered FROM worker WHERE id=1").get()
 const civic=db.prepare("SELECT k,substr(n,1,30) n,substr(v,1,150) v FROM civic LIMIT 200").all()
 const lab=db.prepare("SELECT * FROM lab ORDER BY rowid DESC LIMIT 30").all()
 const mirrors=db.prepare("SELECT substr(j,1,8) j,skill,state FROM mirror ORDER BY rowid DESC LIMIT 100").all()
 const offers=c.offers||{}
 const peers=c.peers.map(p=>p.id.slice(0,8))
 return {civic,lab,mirrors,offers,peers,worker,id:user.id.slice(0,8),earned:String(earned),unverified,jobs:jobs.map(x=>({...x,peer:x.peer.slice(0,8),j:x.j.slice(0,8)}))}
 }finally{db.close()}
}
http.createServer((req,res)=>{
 res.setHeader('Cache-Control','no-store')
 res.setHeader('X-Content-Type-Options','nosniff')
 res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'")
 if(req.headers.host!=='127.0.0.1:'+port||req.method!=='GET'){res.writeHead(403);return res.end()}
 if(req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(page)}
 if(req.url==='/state'){
  res.setHeader('Content-Type','application/json')
  try{return res.end(JSON.stringify(snapshot()))}catch{res.writeHead(503);return res.end('{}')}
 }
 res.writeHead(404);res.end()
}).listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port))
