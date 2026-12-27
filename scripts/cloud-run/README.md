# Cloud Runへのデプロイ

APIをCloud Runへ配備するスクリプト。通常はGitHub Actionsから動き、手で実行するのは
`07-configure-access-keys.sh`だけ。運用の手順は`docs/運用手順.md`「Cloud Runへのデプロイ」
「アクセスキー」、設計は`docs/ddd/11_インフラストラクチャ設計.md`「配備」にある。

| スクリプト                       | 呼び出し元                             | 内容                                                                                           |
| -------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `common.sh`                      | すべて                                 | project・region・serviceなどの共通の値                                                         |
| `ci-resolve-serving-revision.sh` | 手動再デプロイ                         | 100%のtrafficを受けているrevisionと、そのimageのdigest・`engineRevision`を調べる               |
| `ci-deploy-candidate.sh`         | リリース・手動再デプロイ               | 今の版へ100%を固定したまま、`IMAGE_DIGEST`のimageから新しいrevisionを`candidate` tag・0%で作る |
| `ci-smoke-test.sh`               | リリース・手動再デプロイ・ロールバック | Catalogから最小の戦闘のrequestを組み立て、`04-smoke-test.sh`を実行する                         |
| `04-smoke-test.sh`               | `ci-smoke-test.sh`                     | health・Catalog・認証・CORS・戦闘・統計実行・`engineRevision`を確かめる                        |
| `ci-promote-traffic.sh`          | リリース・手動再デプロイ               | smoke testの後に100%へ切り替え、`stable`／`stable-previous` tagを回す                          |
| `ci-rollback-traffic.sh`         | ロールバック                           | 指定したrevision、または`stable-previous`へ100%戻す                                            |
| `07-configure-access-keys.sh`    | 手動                                   | アクセスキーのsecretへ新しいversionを足し、キー別のログベース指標を更新する                    |

## 守っていること

- **imageはdigestで指定する。** tagは後から別のimageへ動かせる。
- **現在の版を特定できないときは配備しない。** `status.traffic`が100%のrevisionだけを現在の版とする。
  `latestReadyRevisionName`は使わない。smoke testに落ちた版もReadyになるためである。
- **ロールバック先は`stable-previous` tagで決める。** 切り替えに成功したときだけ更新される記録で、
  「直近のReady revision」を使うと、smoke testに落ちた版を選ぶことがある。
- **trafficの切り替えとtagの更新は、1回の`update-traffic`で行う。** 分けると、片方だけ失敗したときに
  tagが実際のtrafficと食い違い、次のロールバック先を誤る。
- **revision名は実行ごとに変える。** 同じ名前だとCloud Runは新しいrevisionを作らず、更新した
  secretが読まれない。push: `<sha12>`、再実行: `-a<回数>`、手動再デプロイ:
  `d<imageのdigest12>-r<実行番号>`。再デプロイの名前は稼働中の版の名前から作らない。手で作った版など、
  commitを含まない名前の版へ戻した後でも再デプロイできるようにするためである。
- **再デプロイは稼働中のURLへ問い合わせない。** アクセスキーの更新中は、起動済みのinstanceが古いキーを
  持ったままで、新しいキーでは401になる。`engineRevision`は、配備のときにrevisionへ付けたラベル
  `engine-revision`から読む。ラベルのない古い版ではimageも値を返さないので、
  新しい版が同じdigestのimageを動かしていることで確かめる。
- **再デプロイは設定も稼働中の版から引き継ぐ。** mainの`service.json`を使うと、ロールバック中に古いimageと
  新しい設定という、確かめていない組み合わせができる。設定の変更はリリースで反映する。

## 前提（設定済み）

- Cloud Runのservice、Artifact Registryのrepository、Secret Managerの`api-access-keys`
- Workload Identity Federationと、配備用・実行用のservice account。実行用にはprojectのroleを与えず、
  `api-access-keys`の読み取りだけを許す
- GitHubの`production` environment（mainだけが使える）の変数`GCP_PROJECT_ID`・
  `GCP_WORKLOAD_IDENTITY_PROVIDER`・`GCP_SERVICE_ACCOUNT_EMAIL`と、secret `API_ACCESS_KEY`

このリポジトリは公開なので、project ID・tokenの値・キーをファイル、Issue、PRへ書かない。
