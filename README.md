# ホーム

> English version: [README.en.md](README.en.md)

Muse のホーム画面（TypeScript スペース）です。この README は導入手順と導入時の注意だけを書きます。

## 導入前提

- 導入先は自分の Muse 環境です。既存スペースを上書きしないでください。
- 配置先は `~/workspace/ts-spaces/<slug>/` です。`space.json` の `slug`、配置先フォルダ名、実設定の `SPACE_SLUG`、`vm/install.sh --slug` を一致させます。
- slug を変えると別スペース扱いになります（DB・blobs・VM側パスは slug に紐づきます）。表示名変更目的で slug を変えないでください。`runtime`／`entry` はそのまま、`platformVersion` は導入先環境の値に合わせます。
- 持ち込まないもの: 実設定、実モデル（`character.glb`）・実アイコン、トークン、DB（`app.db*`）、`blobs/`、監査資材（`audits/`・`.harness/`）、`DATA-PLAN.md`、`AGENTS.md`、`.env*`、生成物（`node_modules/`・`dist/` 等）。

## 導入手順

コピペ用指示文:

```text
https://github.com/Reno-Go/Muse-Home.git をcloneして、READMEの導入手順で私のMuse環境にホームスペースとして導入して。既存スペースを上書きしないこと。sampleから実設定（client/src/config.ts、server/src/config.ts）を作り、USER_NAME／CHARACTER_NAME／SPACE_SLUGを私の環境に合わせること（実名は実設定だけに書く）。3Dモデルは条件に合うものを client/src/assets/character.glb に置き、無ければ案内表示のまま導入して報告すること。@hatch/space-sdk のローカルパスを私の環境に合わせ、他の依存のローカルtarball指定はnpm指定に直すこと。ビルドと監査はMuseの通常の流れで行い、動作確認の結果を確認済み／未確認に分けて報告すること。音声は任意で、使う場合だけ vm/install.sh（まず --dry-run）で導入し、既存ラッパーとトークンを上書きしないこと。実データ・実設定・元のモデル／アイコン・生成物は持ち込まないこと。
```

1. clone して `~/workspace/ts-spaces/<slug>/` に置きます。
2. 実設定を作ります（次節）。
3. 3Dモデルとアイコンを用意します（後述。モデルが無くてもビルドでき、配置案内が出ます）。
4. 依存を整えます（「依存関係とデータベース」参照）。
5. Muse の通常の流れ（ビルダーによるビルドと監査）で公開します。DBは `drizzle/` のマイグレーションから新規作成されます。
6. 確認: ページが表示されること、表示名がプレースホルダーのままでないこと、スマホ幅でレイアウトが崩れていないこと。確認できたことと未確認のことを分けて記録してください。

## 実設定（slug・表示名）

実設定は `.gitignore` 対象で、git に上がるのはプレースホルダーの sample だけです。sample から実設定を作り、実名や実ハッシュを sample へ書かないでください。

```sh
cp client/src/config.sample.ts client/src/config.ts
cp server/src/config.sample.ts server/src/config.ts
```

- 両方の `USER_NAME`／`CHARACTER_NAME` を自分の表示名とキャラクター名に書き換え（同じ値にそろえる）、server 側の `SPACE_SLUG` を導入先 slug にします。
- VM側TTSを使う場合だけ、server 側の `TTS_VOICE`／`TTS_INSTRUCTIONS`／`TTS_MODEL`／`TTS_DAEMON_LANGS` と保険キュー用 `VOICE_WORKER_TOKEN_SHA256`（トークンのSHA-256ハッシュのみ。トークン自体は書かない）を実設定に書きます。旧名 `TTS_HTTP_LANGS` のままの実設定も同じ設定として読まれるため、書き換えは不要です。
- 一度コミットしてしまった実設定は `git rm --cached client/src/config.ts server/src/config.ts` で追跡を外します。

## 3Dモデルとアイコン

モデルはリポジトリに含まれません。`client/src/assets/character.glb`（GLB、ファイル名固定）に各自で用意したものを置き、アイコン `icon.webp` も自分の環境で用意してください。無い／読めない場合は部屋と配置案内が表示されます。

モデルの条件（`client/src/room3d.ts` の前提）:

- 単一メッシュ想定。テクスチャ・マテリアル・アニメーションは使われず、色は頂点カラー（`POSITION`／`COLOR_0`／`NORMAL` 必須）で表現します。
- 軸はモデル座標で `+x`=正面（顔）、`+y`=正面から見て右、`+z`=上。
- 大きさと原点はコードが自動調整します（高さ1.16、足裏 `y=0`）。
- 頬の発光は正面下部の左右にピンクの頂点カラーがある前提です。

各自用意する3Dモデル・アイコン・TTS本体／モデル／voice file の権利確認は利用者側で行ってください。

## 依存関係とデータベース

- 依存は npm バージョン指定（`three`、`lucide-react` 等）が正規形です。ローカル tarball 指定（`file:/home/.../*.tgz` 等）が残っていたら npm 指定へ戻し、`bun.lock` に旧パスがあれば再生成してください。例外は `@hatch/space-sdk`（npmに無い Muse 専用SDK）だけで、`file:/opt/hatch/...` パスを自分の環境に合わせます。依存追加は Muse の仕組み（`web_artifacts.add_dependencies`）経由で行います。
- `drizzle/` のマイグレーション（0001〜0016）が現在の全テーブルを作ります。既存DBを取り込む場合は事前に `app.db` のバックアップを推奨します。

## VM側の導入（任意：音声）

音声を使う場合だけ導入します。特定のTTS製品・モデル・声は前提にしません。本体・モデル・参照音声は各自で用意してください。スペース側からの生成依頼は VM常駐デーモンへの Unix socket 経由のみで、HTTP経路やラッパーコマンド経路の設定はありません（デーモンが内部で使う汎用ラッパーはデーモン側の生成手段です）。

同梱物: `vm/home-voice-worker.py`（常駐デーモン）、`vm/home-tts.example.sh`（汎用ラッパー雛形）、`vm/hooks/`（監督／keepaliveスクリプトと hook 定義テンプレート）、`vm/install.sh`（導入スクリプト）。

```sh
vm/install.sh --dry-run   # 変更内容の確認
vm/install.sh             # slug は space.json から。違う場合は --slug <slug>
```

- 配置物は実コピーではなく、すべてリポジトリ内 `vm/` への**シンボリックリンク**（絶対パス）です。リポジトリを更新（`git pull` や `vm/` 編集）すれば導入済みへそのまま反映され、内容変更のための再導入は不要です。デーモンは自分のソース変更を検知し、安定してコンパイルでき、処理中でなければ終了して監督 hook が新コードで再起動します。hook の登録スクリプトは `vm/hooks/*.launcher.sh` の内容そのもの（リポジトリ内スクリプトを実行する薄いランチャー）にしてください。hook 実行系は登録時に保存したスクリプト内容を実行するため、ランチャー経由でリポジトリ側の変更が次回実行から反映されます。実コピーに置き換わったリンクは監督 hook とデーモンが復旧します。hook 定義（プロンプト／間隔／タイムアウト）は登録済み hook 側に保持されるため、テンプレートとずれたら監督 hook がエージェントを起こして再登録させます。編集は導入済みコピーではなくリポジトリ側で行ってください。リポジトリを移動すると絶対リンクが切れるので、移動先から `install.sh` を再実行して張り直してください。
- slug はコードへ置換せず runtime の実ファイル `space-slug` に書き、デーモンと監督がそこから読みます（`HOME_SPACE_SLUG` が優先）。
- 冪等です。既存の実ファイルはリンクへ置き換えます（異なる実ファイルは初回だけ `<配置先>.pre-symlink.bak` へ退避。編集はリポジトリ側で行ってください）。
- TTSの実設定（本体・モデル・参照音声・起動コマンド等）は git 外の実ファイル `~/workspace/scripts/private/home-tts.env`（権限600、`HOME_TTS_CONFIG` で変更可）に書き、ラッパー `~/workspace/scripts/home-tts.sh` 自体はリポジトリへのシンボリックリンクにします。実設定ファイルが無い既存の設定済みラッパーは、設定を実設定ファイルへ移すまで保持します（移行後に再導入、または `--force` でバックアップしてリンク化）。監督 hook がラッパー・実設定・`HOME_TTS_WATCH_FILES`（モデル／参照音声／実行ファイル等）の変更を検知し、安定して検証を通れば、ラッパーが起動して pidfile に記録した常駐サービスだけを再起動します（生成中は延期、未知のリスナーは止めません。エンジン側に `--stop` 等の契約は不要です）。keepalive hook は予備の health 確認です。
- socket 候補は環境変数 `HOME_TTS_SOCKET`（`off` で無効）→ 特権モジュールと同じ場所の `home-tts.sock` → スペースルートの `home-tts.sock` → `/tmp/home-tts.sock` です。
- 保険キューのトークンが無ければ権限600で生成し、値は表示せずSHA-256ハッシュだけを提示します。そのハッシュを実設定 `VOICE_WORKER_TOKEN_SHA256` に書いて再ビルドしてください。トークンと返答文はコード・README・ログ・画面・チャットに出さないでください。
- トークン・ハッシュ・heartbeat・runtime状態・キャッシュ・モデル／参照音声・生成音声はリンク対象ではなく git 対象外の実ファイルです。hook 登録自体は Muse 側の操作が必要です。

残る初期化は、TTS常駐サービスの用意と実設定ファイルへの記入、トークンハッシュの記入、hook 登録の3つです。

## 公開・再配布時の注意

- `client/src/assets/character.glb` と `icon.webp` は再配布権利が未確認のため、公開時は除外し自作のものに差し替えてください。波音BGMは CC0 のため同梱できます。
- 実データ（`app.db*`・`blobs/`）、`DATA-PLAN.md`、`audits/`、実設定、音声資産（モデル・参照音声・生成音声・トークン・socket・キャッシュ）は公開対象に含めないでください（`.gitignore` で分離済み）。

## ライセンス

コードは MIT License（`LICENSE`、著作権者 RenoGo）です。

波音BGM（`client/src/assets/waves.mp3`）はコードのMITとは別に CC0 です。同梱・再配布できます。

- 「Gentle ocean waves fizzing bubbles 2.WAV」by jackmichaelking
- 出典: https://freesound.org/people/jackmichaelking/sounds/610325/
- ライセンス: CC0（パブリックドメイン）。試聴用30秒切り出しから継ぎ目をクロスフェードした約26秒のループ素材として同梱しています
