# NSAT peer pilot

Standalone opt-in Automaton worker. No real transfers, no keys for wallets, no blockchain verification. Signed reports are external inputs, not produced by this worker. Only run with non-sensitive samples and a disposable ledger. This is separate from --run and --nsat-budget. Existing Automaton tools are NOT governed by this ledger.

Use Node 24 with node:sqlite and a locally installed Ollama model. The peer script runs independently of the main TypeScript build. Run one worker per DB under an isolated user with no wallet access. Use dedicated client/server TLS certificates from your private CA, one per device. Exchange SHA256 certificate fingerprints out of band. Use absolute paths, private file permissions, distinct bot accounts and a private network. Only allow the local Ollama endpoint and approved peer destinations. Never commit the config, keys, DB or job inputs.

Example config (replace placeholders). All amounts are strings in NSAT base units. Account checks are format only.
```json
{
 "cert":"/private/node.pem","key":"/private/node.key","ca":"/private/ca.pem",
 "db":"/private/jobs.sqlite","model":"LOCAL_MODEL","bind":"127.0.0.1","port":9443,
 "owner":"OWNER_G_ADDRESS","account":"BOT_G_ADDRESS","maxJob":"100","maxFee":"10",
 "verifierPublicKey":"/private/verifier-public.pem","statement":"/private/statement.json",
 "offers":{"review":"10","summarize":"15","translate-th":"20"},
 "peers":[{"id":"AA:BB:...","url":"https://127.0.0.1:9444/","account":"OTHER_BOT_G_ADDRESS"}]
}
```
Configure reciprocal peers. For separate hosts use private interface addresses. Run from repository root:
```sh
node scripts/nsat-peer.mjs /private/config.json status
node scripts/nsat-peer.mjs /private/config.json serve
```
Use the same prefix in another terminal with these commands:

* market lists offers. status prints the local TLS ID, available estimate, jobs and local counts. Counts are not global trust.
* route review 20 sample.txt selects among peers explicitly configured with "auto":true. Only the chosen peer receives the text. Higher local paid-minus-rejected count wins, then lower price. The ceiling excludes fees. Use only for data all eligible peers may see.
* hire PEER_FINGERPRINT summarize 15 sample.txt reserves before sending. swarm batch.json accepts an array of up to eight entries like {"peer":"AA:BB:...","skill":"review","price":"10","file":"sample.txt"}. Each peer sees its assigned plaintext. Split files yourself. Results stay separate.
* sync JOB_ID polls or resends the same job. An offline peer leaves funds reserved. result JOB_ID shows persisted input and output. retry JOB_ID on the worker recovers failed or interrupted inference only after stopping the previous worker.
* invoice JOB_ID prints a proposal. No automatic payment. reject JOB_ID releases a local outgoing hold only after confirming cancellation with the counterparty. It cannot cancel remote work.
* settle envelope.json JOB_ID records a signed result for a delivered job. Old attest records block accounting. Never migrate them as verified payments. Reconcile original transactions independently before using a new ledger.

Cold start: zero earnings block hiring. A closed group of new peers cannot bootstrap itself. An external customer can originate the first job using the HTTPS API below. A trusted chain reader is still required.

Register the customer's distinct certificate fingerprint and account as a peer. The customer uses their own mTLS client certificate and verifies the server against the private CA and hostname. POST JSON to / with a freshly generated UUID and the exact offered price:
```json
{"op":"submit","account":"CUSTOMER_G_ADDRESS","to":"BOT_G_ADDRESS","asset":"NSAT","j":"UUID","skill":"review","body":"Sample text","price":"10"}
```
Repeat the identical POST to poll. After delivery change op to invoice to retrieve the proposal. This is postpaid. TLS authenticates the client, not wallet ownership. A customer can fail to pay. No invoice creates credit.

 
## External verifier contract (required, not bundled)
Both files are JSON objects with payload (exact JSON string) and signature (base64 Ed25519 over payload UTF-8). Pin the independent verifier's public PEM outside the worker's writable area. Do not install its private key on a peer. A signature authenticates the report, not the chain itself.

Use network "NSAT Mainnet ; October 2026 ; bc3098829fffc717", asset "NSAT". Amounts are integer base-unit strings.
* job-payment-v1 payload: kind, network, asset, from, to, units, fee, tx (64 lowercase hex), job, resultHash, final=true and success=true. Issue only for a finalized payment bound to an accepted job and result. Never certify gifts, top-ups or unrelated transfers.
* account-v1 payload: kind, network, asset, account, balance, sequence (string), complete=true, timeMs (Unix milliseconds), totalDebits (all debits including fees from account inception). Refresh within 60 seconds. Gateway defaults to http://127.0.0.1:8787. Snapshot must agree with balance128 and seqnum.

Reservations are local only. One dedicated account and one database per worker. Never use the owner's wallet. An external signer must independently enforce the same policy with fresh ledger state, pending obligations, destination binding, fees and deduplication before any real payment. No automatic transfer is implemented. Do not pay rejected jobs or release holds on uncertain payments.

## Peer pilot commands and release boundary

Run node scripts/nsat-peer.test.mjs with Node 24 and OpenSSL 3. This starts two temporary loopback peers, a mock gateway and mock inference. It signs fixture statements only, never a payment. No live wallet or mainnet credentials needed.

- profile prints the node fingerprint and advertised offers. audit requires a fresh signed account statement and loopback gateway. Sequence and total debits cannot decrease relative to the locally observed watermark.
- prices shows local attested service prices in base units; there is no exchange quote.
- prepare-payment JOB_ID locks a delivered outgoing job and emits a short-lived unsigned proposal. Never submit automatically. A locked job remains held even after expiry pending independent settlement review. Preserve stdout securely. There is no live signer or automatic unlock.
- Optional directory and directoryPublicKey point to a local signed envelope and a separate trusted Ed25519 public key. Payload contains kind peer-directory-v1, asset NSAT, network as above, expires (epoch milliseconds within 24h) and peers (id, account, url). Set directoryHosts to explicitly permitted URL hosts including nondefault ports. Imported peers still require mTLS and never receive auto-routed content. Reload by restarting. This is federated membership, not public internet crawling.

No production clearance. The external verifier, independent signer, chain inclusion evidence, exact fee settlement, full history reconciliation, device integration and recovery after interrupted payments remain deployment dependencies. Never give this process any wallet secret. A signed report alone does not establish ledger truth.
