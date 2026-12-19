# NSAT peer pilot

Standalone opt-in Automaton worker. No real transfers, no keys for wallets, no blockchain verification. Only run with non-sensitive samples and a disposable ledger. This is separate from --run and --nsat-budget. Existing Automaton tools are NOT governed by this ledger.

Use the project's Node dependencies including better-sqlite3 and a locally installed Ollama model. Run one worker per DB under an isolated user with no wallet access. Use dedicated client/server TLS certificates from your private CA, one per device. Exchange SHA256 certificate fingerprints out of band. Use absolute paths, private file permissions, distinct bot accounts and a private network. Only allow the local Ollama endpoint and approved peer destinations. Never commit the config, keys, DB or job inputs.

Example config (replace placeholders). All amounts are strings in NSAT base units. Account checks are format only.
```json
{
 "cert":"/private/node.pem","key":"/private/node.key","ca":"/private/ca.pem",
 "db":"/private/jobs.sqlite","model":"LOCAL_MODEL","bind":"127.0.0.1","port":9443,
 "owner":"OWNER_G_ADDRESS","account":"BOT_G_ADDRESS","maxJob":"100",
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
* hire PEER_FINGERPRINT summarize 15 sample.txt reserves before sending. swarm batch.json accepts an array of up to eight entries like {"peer":"AA:BB:...","skill":"review","price":"10","file":"sample.txt"}. Each peer sees its assigned plaintext. Split files yourself. Results stay separate.
* sync JOB_ID polls or resends the same job. An offline peer leaves funds reserved. result JOB_ID shows persisted input and output. retry JOB_ID on the worker recovers failed or interrupted inference only after stopping the previous worker.
* invoice JOB_ID prints a proposal. No automatic payment. reject JOB_ID releases a local outgoing hold only after confirming cancellation with the counterparty. It cannot cancel remote work.
* attest receipt.json is a local bookkeeping assertion on each side. Use invoice fields plus network "NSAT Mainnet", final true and tx (64 lowercase hex characters). Only record operator-reviewed job payments. Never use synthetic receipts for real balances.

Cold start: zero earnings block hiring. A closed group of new peers cannot bootstrap itself. An external customer can originate the first job using the HTTPS API below. A trusted chain reader is still required.

Register the customer's distinct certificate fingerprint and account as a peer. The customer uses their own mTLS client certificate and verifies the server against the private CA and hostname. POST JSON to / with a freshly generated UUID and the exact offered price:
```json
{"op":"submit","account":"CUSTOMER_G_ADDRESS","to":"BOT_G_ADDRESS","asset":"NSAT","j":"UUID","skill":"review","body":"Sample text","price":"10"}
```
Repeat the identical POST to poll. After delivery change op to invoice to retrieve the proposal. This is postpaid. TLS authenticates the client, not wallet ownership. A customer can fail to pay. No invoice creates credit.

 Do not treat attest as proof. It can be forged locally. This pilot excludes deposits by workflow only. It does not track fees, external debits or reversals. Before live spending require independent finalized transfer matching, unique job attribution, dedicated wallet isolation, fee-inclusive reservations, live reconciliation and an idempotent signer enforcing limits outside the model. Never authorize a transfer from these estimates.
