// Run under a separate OS identity. No private-key import or arbitrary signing RPC.
import fs from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes,generateKeyPairSync,sign,createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
const MAIN='NSAT Mainnet ; October 2026 ; bc3098829fffc717'
export const SIM='Automaton offline fixture only'
const hash=x=>createHash('sha256').update(x).digest('hex')
const number=x=>{assert(typeof x==='string'&&/^(0|[1-9][0-9]{0,38})$/.test(x)&&BigInt(x)<2n**127n);return BigInt(x)}
const binding=r=>Buffer.from(JSON.stringify([r.kind,r.network,r.asset,r.job,r.resultHash,r.from,r.to,r.units,r.tx]))
export async function treasury(c,simulation=false){
  const network=simulation?SIM:MAIN
  const codec=fs.readFileSync(c.codec), wallet=fs.readFileSync(c.wallet)
  assert(hash(codec)==='60773378e909777480ab176d6e8a69d70efa27de93b3e7f1929ae666f35b18a4' && hash(wallet)==='de7bbc5579390ee239a7a540757d629068061ef3321fc39a6fa1bc6ddaa9e279')
  const {encodeG,decodeG,ed25519Pub,ed25519Verify,ed25519Sign}=await import(pathToFileURL(c.codec))
  const {buildSignedTx}=await import(pathToFileURL(c.wallet))
  const db=new DatabaseSync(c.store)
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
  CREATE TABLE IF NOT EXISTS vault(network TEXT, owner TEXT, seed BLOB, priv TEXT, pub TEXT, seq TEXT);
  CREATE TABLE IF NOT EXISTS records(job TEXT PRIMARY KEY,tx TEXT UNIQUE,dir TEXT,units TEXT,fee TEXT,receipt TEXT,wire TEXT,seq TEXT,done INTEGER)`)
  const one=q=>db.prepare(q).get()
  function atomic(fn){
    db.exec('BEGIN IMMEDIATE')
    try{const x=fn(); db.exec('COMMIT');return x}catch(e){db.exec('ROLLBACK');throw e}
  }
  decodeG(c.owner)
  const v=atomic(()=>{
    if(!one('SELECT * FROM vault')){
      const kp=generateKeyPairSync('ed25519')
      db.prepare('INSERT INTO vault VALUES(?,?,?,?,?,NULL)').run(network,c.owner,randomBytes(32),
        kp.privateKey.export({type:'pkcs8',format:'pem'}),kp.publicKey.export({type:'spki',format:'pem'}))
    }
    return one('SELECT * FROM vault')
  })
  const bot=encodeG(ed25519Pub(v.seed))
  assert(v.owner===c.owner&&v.network===network&&bot!==c.owner)
  const seal=data=>{
    const payload=JSON.stringify(data)
    return {payload,signature:sign(null,Buffer.from(payload),v.priv).toString('base64')}
  }
  async function api(base,path,wire){
    assert(/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(base))
    const res=await fetch(base+path,{signal:AbortSignal.timeout(8000),redirect:'error',
      ...(wire?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({envelope_xdr:wire})}:{})})
    assert(res.ok)
    return res.json()
  }
  async function live(){
    const s=await api(c.gateway,'/api/v1/network/status')
    assert(s.gateway==='ok'&&s.network===network)
    const a=await api(c.gateway,'/api/v1/account?acc='+bot)
    assert(a.status!=='not_found' && (a.account===undefined||a.account===bot))
    number(a.balance128)
    const seq=String(a.seqnum)
    assert(number(seq)<BigInt(Number.MAX_SAFE_INTEGER))
    return {seq,balance:a.balance128}
  }
  function totals(a){
    const seq=one('SELECT seq FROM vault').seq
    if(seq===null)db.prepare('UPDATE vault SET seq=?').run(a.seq)
    else assert.equal(seq,a.seq,'Unreconciled account sequence')
    let income=0n,debits=0n
    for(const r of db.prepare('SELECT * FROM records').all()){
      assert(r.done,'Unconfirmed payment: reconcile before proceeding')
      if(r.dir==='in')income+=number(r.units)
      else debits+=number(r.units)+number(r.fee)
    }
    const liquid=number(a.balance)-number(c.reserve)
    return {debits,available:liquid<income-debits?liquid:income-debits}
  }
  function invoice(x){
    assert(x && typeof x.result==='string' && x.result.trim() && x.account!==bot && x.account!==c.owner)
    assert(['in','out'].includes(x.dir)&&number(x.price)>0n)
    decodeG(x.account)
    return {kind:'job-payment-v1',network,asset:'NSAT',job:x.j,resultHash:hash(x.result),
      from:x.dir==='in'?x.account:bot,to:x.dir==='in'?bot:x.account,units:x.price}
  }
  async function verified(r){
    assert(typeof r.tx==='string'&&/^[0-9a-f]{64}$/.test(r.tx))
    const a=await live()
    const [conf,t]=await Promise.all([api(c.indexer,'/v1/confirmations/'+r.tx),api(c.indexer,'/v1/tx/'+r.tx)])
    assert(conf.hash===r.tx&&conf.status==='confirmed'&&conf.result_code==='txSUCCESS')
    assert(Number.isSafeInteger(conf.ledger)&&conf.ledger>0&&t.ledger===conf.ledger)
    assert(t.hash===r.tx&&t.success===true&&t.result_code==='txSUCCESS'&&t.source===r.from)
    assert(Array.isArray(t.ops)&&t.ops.length===1)
    const op=t.ops[0]
    assert(op.kind==='payment'&&op.source===r.from&&op.destination===r.to&&op.asset==='native'&&op.amount_stroops===r.units)
    number(String(t.fee))
    return {a,fee:String(t.fee)}
  }
  async function credit(x,claim){
    assert(x.dir==='in'&&x.state==='delivered')
    const r={...invoice(x),tx:claim.tx}
    assert(ed25519Verify(Buffer.from(claim.signature,'base64'),binding(r),decodeG(r.from)))
    const {a,fee}=await verified(r)
    return atomic(()=>{
      totals(a)
      const receipt=seal({...r,fee,success:true,final:true})
      db.prepare("INSERT INTO records VALUES(?,?,'in',?,?,?,NULL,NULL,1)").run(x.j,r.tx,r.units,fee,JSON.stringify(receipt))
      return receipt
    })
  }
  async function pay(x){
    assert(x.dir==='out'&&x.state==='reserved-payment'&&c.allowed.includes(x.account))
    const r=invoice(x)
    const fee=number(c.fee),cost=number(r.units)+fee
    assert(fee>0n&&fee<=number(c.maxFee)&&fee<=4294967295n&&cost<=number(c.maxTotal))
    const a=await live()
    function authorize(){
      assert(totals(a).available>=cost,'Insufficient earnings')
      assert(!db.prepare('SELECT 1 FROM records WHERE job=?').get(x.j))
    }
    atomic(authorize)
    const seq=Number(a.seq)+1
    const signed=await buildSignedTx({seed32:v.seed,netPassphrase:network,destG:r.to,amount:r.units,fee:Number(fee),seq,create:false})
    assert(signed.pubkeyG===bot)
    r.tx=signed.txHashHex
    const claim={tx:r.tx,signature:Buffer.from(ed25519Sign(v.seed,binding(r))).toString('base64')}
    atomic(()=>{
      authorize()
      db.prepare("INSERT INTO records VALUES(?,?,'out',?,?,?,?,?,0)").run(x.j,r.tx,r.units,c.fee,JSON.stringify({...r,claim}),signed.envelopeBase64,String(seq))
    })
    return {tx:r.tx,submitted:false}
  }
  const find=j=>db.prepare('SELECT * FROM records WHERE job=?').get(j)
  async function relay(j){
    const row=find(j)
    assert(row?.dir==='out'&&!row.done&&c.relay===true)
    const a=await live(),r=JSON.parse(row.receipt)
    assert(c.allowed.includes(r.to)&&r.from===bot&&r.to!==c.owner&&Number(a.seq)+1===Number(row.seq))
    assert(number(a.balance)>=number(row.units)+number(row.fee)+number(c.reserve))
    await api(c.gateway,'/api/v1/tx',row.wire)
    return {tx:row.tx,confirmed:false}
  }
  async function confirm(j){
    const row=find(j)
    assert(row?.dir==='out'&&!row.done)
    const {claim,...r}=JSON.parse(row.receipt)
    const {a,fee}=await verified(r)
    assert(a.seq===row.seq&&fee===row.fee)
    return atomic(()=>{
      const proof=seal({...r,fee,success:true,final:true})
      assert.equal(db.prepare('UPDATE records SET done=1,receipt=?,wire=NULL WHERE job=? AND done=0').run(JSON.stringify({proof,claim}),j).changes,1)
      db.prepare('UPDATE vault SET seq=?').run(row.seq)
      return {proof,claim}
    })
  }
  async function statement(){
    const a=await live()
    return atomic(()=>seal({network,asset:'NSAT',account:bot,kind:'account-v1',balance:a.balance,
      sequence:a.seq,complete:true,totalDebits:String(totals(a).debits),timeMs:Date.now()}))
  }
  return {bot,publicKey:v.pub,credit,pay,confirm,relay,statement,
    receipt(j){const row=find(j);assert(row?.done);return JSON.parse(row.receipt)},
    close(){v.seed.fill(0);db.close()}}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  process.umask(0o077)
  const [file,command,j,claim]=process.argv.slice(2)
  const c=JSON.parse(fs.readFileSync(file))
  const t=await treasury(c)
  function job(){
    const db=new DatabaseSync(c.peerDb,{readOnly:true})
    try{
      assert.equal(db.prepare('SELECT account FROM identity').get().account,t.bot)
      return db.prepare('SELECT * FROM jobs WHERE j=?').get(j)
    }finally{db.close()}
  }
  try{
    let out
    switch(command){
      case 'identity':out={account:t.bot,publicKey:t.publicKey};break
      case 'credit':out=await t.credit(job(),JSON.parse(fs.readFileSync(claim)));break
      case 'statement':out=await t.statement();break
      case 'pay':out=await t.pay(job());if(c.relay===true)out=await t.relay(j);break
      case 'relay':out=await t.relay(j);break
      case 'confirm':out=await t.confirm(j);break
      case 'receipt':out=t.receipt(j);break
      default:throw Error('Unknown action')
    }
    console.log(JSON.stringify(out))
  }finally{t.close()}
}
