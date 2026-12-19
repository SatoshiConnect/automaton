import {treasury,SIM} from './nsat-treasury.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import {tmpdir} from 'node:os'
import {createHash,randomBytes} from 'node:crypto'
import {pathToFileURL} from 'node:url'
const [codec,wallet]=process.argv.slice(2)
const {encodeG,ed25519Pub,ed25519Sign}=await import(pathToFileURL(codec))
const dir=fs.mkdtempSync(tmpdir()+'/treasury-')
const seed=randomBytes(32),payer=encodeG(ed25519Pub(seed)),owner=encodeG(randomBytes(32)),dest=encodeG(randomBytes(32))
let seq=7,detail,wire,net=SIM
const server=http.createServer(async(req,res)=>{
 const u=req.url
 if(req.method==='POST'){let body='';for await(const b of req)body+=b;wire=JSON.parse(body).envelope_xdr}
 res.end(JSON.stringify(u.includes('status')?{gateway:'ok',network:net}:u.includes('account')?{balance128:'50000',seqnum:seq}:
 u.includes('confirmations')?{...detail,status:'confirmed'}:detail))
})
await new Promise(ok=>server.listen(0,'127.0.0.1',ok))
const base='http://127.0.0.1:'+server.address().port
const c={store:dir+'/mock',codec,wallet,owner,gateway:base,indexer:base,allowed:[dest],fee:'10',reserve:'100',maxFee:'10',maxTotal:'500',relay:true}
let t
try{
 t=await treasury(c,true)
 const x={dir:'in',state:'delivered',account:payer,j:'job1',result:'delivery',price:'100'}
 const out={...x,dir:'out',state:'reserved-payment',account:dest,j:'job2',price:'90'}
 await assert.rejects(t.pay(out))
 const h='a'.repeat(64)
 const msg=Buffer.from(JSON.stringify(['job-payment-v1',SIM,'NSAT',x.j,createHash('sha256').update(x.result).digest('hex'),payer,t.bot,x.price,h]))
 const claim={tx:h,signature:Buffer.from(ed25519Sign(seed,msg)).toString('base64')}
 function tx(hash,source,destination,amount_stroops){return {hash,ledger:10,success:true,result_code:'txSUCCESS',fee:10,source,ops:[{kind:'payment',source,destination,amount_stroops,asset:'native'}]}}
 detail=tx(h,payer,t.bot,'99')
 await assert.rejects(t.credit(x,claim))
 detail=tx(h,payer,t.bot,'100')
 net='wrong'
 await assert.rejects(t.credit(x,claim))
 net=SIM
 await assert.rejects(t.credit({...x,result:'other'},claim))
 await t.credit(x,claim)
 await assert.rejects(t.credit(x,claim))
 await assert.rejects(t.pay({...out,price:'91'}))
 await assert.rejects(t.pay({...out,account:owner}))
 const pending=await t.pay(out)
 await assert.rejects(t.pay({...out,j:'job3'}))
 await t.relay(out.j)
 assert(Buffer.from(wire,'base64').length>100)
 await assert.rejects(t.confirm(out.j))
 seq++
 detail=tx(pending.tx,t.bot,dest,'90')
 await t.confirm(out.j)
 assert.equal(JSON.parse((await t.statement()).payload).totalDebits,'100')
 await assert.rejects(t.pay({...out,j:'job4',price:'1'}))
 console.log('PASS simulation only: income, destination, network, replay, fee, signing, relay and confirmation')
}finally{server.close();t?.close();fs.rmSync(dir,{recursive:true,force:true})}
