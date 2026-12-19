# SatoshiCore World pilot — PR 5

Node 24, node:sqlite, Ollama and per-device storage. Use docs/nsat-peer.md for TLS enrollment. Each host is independently installed by its operator. No copying executables, signing credentials or personal files to peers. No public control endpoint.

Run node scripts/nsat-peer.mjs peer.json serve on each host under a local process supervisor with restart delay above 30 seconds. Each worker needs its own db and distinct account. Bind to an authenticated private network for cross-host operation. Run node scripts/nsat-city.mjs peer.json on a worker and open http://127.0.0.1:8791 locally. A remote screen requires a trusted authenticated tunnel. Opening HTML as a file shows fixtures. The data view polls every five seconds when visible. Demo numbers are not Mainnet evidence.

## Buildings
All commands below follow node scripts/nsat-peer.mjs peer.json. The map is read-only; actions are CLI or background tasks.
1. Home: profile, result JOB, persisted local history.
2. School: paid and rejected peer history informs route per skill.
3. University: world experiment review compares two bounded instructions on fixed numeric tasks. Set learn true for one idle trial per hour at full capacity. It optimizes a format proxy, not semantic correctness. Disable learn to stop trials.
4. Factory: serve runs text jobs via local inference.
5. Company: swarm batch.json dispatches work; optional non-billable backup below.
6. Bank: audit and signed settlement. See treasury pilot limitations. No replication of spending authority.
7. Market: market and offers, hire or route.
8. Hospital: worker heartbeat and recovery of interrupted local jobs after service restart.
9. Court: world dispute JOB REASON holds a delivered outgoing job before payment preparation. world resolve JOB REASON restores it to delivered after manual review. Local review only.
10. Council: set council true on trusted voters. world vote review votes locally; world vote review PEER sends a vote to that node. A majority selects queue priority only. Each host owns its policy. No global consensus.
11. Library: world publish TITLE TEXT explicitly discloses text to enrolled peers. world read PEER returns published entries.
12. Power: capacity pause/light/normal/full caps worker activity. Load and free memory select delays 30/8/3/1.5 seconds. Pause stops new inference. Recovery needs three favorable observations per level. Not a hard RAM limit; choose a model that fits. Windows load average may be unavailable.
13. Communications: peer list is configured membership, not proof of connectivity. Mirror state tracks replicated text work.
14. Statistics: local state counts for up to 500 latest jobs. prices shows local prices.
15. Lab: lab rows persist comparison scores. Only two predefined prompts can be selected.
16. Command: outstanding work and the mirror queue. No arbitrary execution or key access.

## Continuity
Both operators must set backup true in reciprocal static peer entries with working URLs. Run world mirror PEER review "non-sensitive sample". Save returned j. The original must acknowledge successful staging before relying on the standby. On the second host run world lookup JOB. During an outage the standby can repeat pure inference from the stored input. If both hosts survive, result replication is best effort. Partition may produce two outputs. Do not use for payments, side effects or confidential inputs. Failed replicas and interrupted staging require operator review. This does not migrate paid queues or wallet keys.

## Evidence
node scripts/nsat-peer.test.mjs uses two loopback TLS processes and one synthetic inference server. It kills the primary while working, checks standby completion, and exercises disputes, voting, library, lab, resource transitions and dashboard state. Run node scripts/nsat-treasury.test.mjs with the two wallet source paths described in docs/nsat-city.md separately. Physical outage acceptance requires two independent hosts, inference services, power and storage. Confirm the second host returns the same job ID after the first powers off. Never share a wallet seed or live database.
