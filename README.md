# ホーム

> English version: [README.en.md](README.en.md)

海の見える淡い青と白の3Dの部屋で、キャラクターが時計と天気に合わせて暮らし、チャットで話しかけられるホーム画面です。

スマホ幅では右下のチャットボタンから入力欄を開き、PCなど幅768px以上の画面では最下部にチャット入力欄が常時表示されます（送信後も開いたままです）。

## 自分のMuseへ渡す指示文（コピペ用）

導入したい場合は、以下のブロックをそのまま自分のMuseに渡してください。

```text
https://github.com/Reno-Go/Muse-Home.git をcloneして、READMEの「Museへの導入手順」に従って、私のMuse環境にホームスペースとして導入して。

- cloneして ~/workspace/ts-spaces/<slug>/ に配置し、既存スペースを上書きしないこと
- sampleから実設定ファイル（client/src/config.ts と server/src/config.ts）を作り、USER_NAMEを私の表示名に、CHARACTER_NAMEをキャラクター名に、server側のSPACE_SLUGを導入先スペースのslugに書き換えること。実名は実設定にだけ書き、sampleには書かないこと
- プロンプト・セリフ・UI文言・名前は自分の環境に合わせて変更すること（server/src/prompts.ts、client/src/lines.ts、client/src/i18n.ts、config.ts。READMEの「カスタマイズできるファイル」参照）
- 3DモデルはREADMEの条件（GLB形式・軸・頂点カラー）に合うものを client/src/assets/character.glb に配置すること。無ければ配置案内が出る状態で先に導入し、その旨を報告すること
- @hatch/space-sdk のローカルパスを私の環境に合わせ、他の依存に絶対パスが残っていたらnpmのバージョン指定に書き換えること
- ビルドはMuseの通常の流れ（ビルダーによるビルドと監査）で行い、手作業でビルド成果物を配置しないこと
- 動作確認（部屋の全画面表示、時計と天気、キャラクター表示、チャット返答、履歴ウィンドウ、表示名がプレースホルダーでないこと、スマホ幅のレイアウト）まで行い、確認できたことと未確認のことを分けて報告すること
- 除外対象（app.db等の実データ、DATA-PLAN.md、audits/、.harness/、AGENTS.md、.env*、元の実設定、元のcharacter.glb、icon.webp、node_modules/やdist等の生成物）は持ち込まないこと
```

## Museへの導入手順（別のMuse向け）

このリポジトリは Muse の TypeScript スペースです（`space.json` の `runtime: "typescript"`）。Muse の外で単体実行する手順ではなく、自分の Muse 環境にスペースとして取り込む手順を以下に示します。名前・モデル・除外対象の詳細は後述の各セクションを参照してください。

1. **clone して配置する**
   リポジトリを clone し、自分の環境の `~/workspace/ts-spaces/<slug>/` に置きます。slug を変える場合は `space.json` の `slug`（と必要なら `name` / `description`）を自分の環境に合わせてください。`runtime` と `entry`（`client/dist/index.html`）はそのままにします。`platformVersion` は環境側が管理する値なので、自分の環境の値に合わせ、無理に書き換えないでください。既存のスペースを上書きしないよう、配置先が空であることを確認してください。
2. **実設定ファイルを作る**
   「名前の設定」の手順どおり、sample をコピーして `client/src/config.ts` と `server/src/config.ts` を作り、`USER_NAME` と `CHARACTER_NAME` のプレースホルダーを、自分のユーザーの表示名とキャラクター名に書き換えます（クライアントとサーバーで同じ値）。あわせて server 側の `SPACE_SLUG` を導入先スペースの slug（`space.json` の `slug`）に書き換えてください。実名は実設定ファイルにだけ書き、sample には書かないでください。キャラクターの口調・セリフを変えたい場合は「カスタマイズできるファイル」を参照してください。
3. **3Dモデルを配置する**
   「3Dモデルの準備」の条件（GLB 形式・軸・頂点カラー）に合う自作モデルを `client/src/assets/character.glb` に置きます。モデルが無くてもビルドは成功し、部屋と配置案内が表示されるので、後から置いて再ビルドしても構いません。アイコン（`icon.webp`）もリポジトリには含まれないため、自分の環境で用意・生成してください。
4. **`@hatch/space-sdk` のローカルパスを自分の環境に合わせる**
   `package.json` の `@hatch/space-sdk` は npm に無い Muse 専用 SDK で、`file:/opt/hatch/...` のローカルパス参照になっています。そのパスが自分の環境に存在するか確認し、無ければ自分の環境の SDK の場所に書き換えてください。あわせて、他の依存関係に前環境の絶対パス（`file:/home/...` の tarball 参照など）が残っていたら、npm のバージョン指定に書き換えます。`bun.lock` に旧環境の絶対パスが含まれている場合は削除して再生成してください。依存パッケージの追加・変更は、Muse の依存追加の仕組み（`web_artifacts.add_dependencies`）経由で行い、手作業の `bun add` / `bun install` で済ませないでください。
5. **ビルドして導入する**
   Muse のウェブアーティファクトの通常の流れ（ビルダーによるビルドと監査）でビルド・公開します。手作業でビルド成果物を配置する形にはしないでください（`.space-build/` などは生成物です）。データベースは `drizzle/` のマイグレーションから新規に作られるため、元の `app.db` は持ち込まず、チャット履歴は空の状態から始まります（マイグレーションの扱いは「データベース（drizzle）」参照）。
6. **動作確認する**
   スペースを開いて、次を確認してください。
   - 部屋が全画面に表示され、時計と天気が出ること
   - キャラクターが表示されること（モデル未配置の場合は配置案内が出ること）
   - 話しかけると AI の返答が吹き出しに表示されること
   - チャット履歴ウィンドウが開けること（所有者のみ表示）
   - 表示名がプレースホルダー（`{{userName}}` / `{{characterName}}`）のままになっていないこと
   - スマホ幅でレイアウトが崩れていないこと
7. **除外対象を持ち込まない**
   次のものは公開・導入対象ではありません。clone 元に混ざっていたら取り込まず、自分の環境で新規に作るか、用意し直してください（詳細は「.gitignore の除外対象」参照）。
   - 実データ: `app.db`、`app.db-shm`、`app.db-wal`（チャット履歴など）
   - 開発メモ・監査・内部ファイル: `DATA-PLAN.md`、`audits/`、`.harness/`、`AGENTS.md`、`.xmds-icon`
   - 機密・実名入り設定: `.env*`、元の `client/src/config.ts` / `server/src/config.ts`（自分の実設定を作る）
   - 権利未確認アセット: 元の `client/src/assets/character.glb`、`icon.webp`（自作のものに差し替える）
   - 依存・生成物: `node_modules/`、`client/dist/`、`server/dist/`、`.space-build/` などのビルド成果物

## 名前の設定

表示名はコードに直接書かず、設定ファイルに分離しています。実設定ファイル（実名を書く方）は `.gitignore` 対象で git に上がらず、git に上がるのはプレースホルダーの sample ファイルだけです。

| 用途 | クライアント | サーバー |
| --- | --- | --- |
| sample（git 対象） | `client/src/config.sample.ts` | `server/src/config.sample.ts` |
| 実設定（git 対象外） | `client/src/config.ts` | `server/src/config.ts` |

### セットアップ手順

1. sample をコピーして実設定ファイルを作ります。

   ```sh
   cp client/src/config.sample.ts client/src/config.ts
   cp server/src/config.sample.ts server/src/config.ts
   ```

2. 作った `config.ts` の両方で、`USER_NAME`（`{{userName}}`）と `CHARACTER_NAME`（`{{characterName}}`）のプレースホルダーを、表示したい自分の名前とキャラクター名に書き換えます。どちらもプレースホルダーのままにしないでください。server 側の `SPACE_SLUG`（`{{spaceSlug}}`）は導入先スペースの slug に書き換えてください（実行中作業の確認結果を保存する先の特定に使います）。
3. クライアントとサーバーの `config.ts` は同じ値にそろえてください。

実名は `config.ts` にだけ書き、sample ファイルには書かないでください。なお、`.gitignore` は「まだ git に追跡されていないファイル」にしか効きません。もし `config.ts` を一度コミットしてしまった場合は、追跡を外してからコミットし直してください。

```sh
git rm --cached client/src/config.ts server/src/config.ts
```

## カスタマイズできるファイル

変更する予定がありうる文面は、コードに直接書かず次のファイルに切り出しています。変えたい場合は該当ファイルだけを編集して再ビルドすればよく、他のコードを触る必要はありません。導入時は、名前・口調・セリフを自分の環境に合わせて変更してください。

| ファイル | 何が入っているか | 変更が必要な場面 |
| --- | --- | --- |
| `server/src/prompts.ts` | AI 返答の system プロンプト（日本語版・英語版。キャラクターの性格・口調・返答の長さ）、会話プロンプトの組み立て文面、実行中作業確認のエージェント指示文 | キャラクターの性格・口調を変えたいとき |
| `client/src/lines.ts` | 定型セリフ集（日本語版・英語版。時間帯・天気・場所ごとの独り言、なでる／ダンス／タップ等の反応、返答失敗時のセリフ） | 定型セリフの文面・口調を変えたいとき |
| `client/src/i18n.ts` | 表示言語の判定（端末の言語設定）と UI 文言辞書（日本語版・英語版。ボタン・履歴・天気／時間帯ラベル・案内文など）、日付／時刻の書式 | UI 文言を変えたいとき、言語判定を変えたいとき |
| `client/src/config.ts` / `server/src/config.ts`（実設定、git 対象外） | 表示名（`USER_NAME` / `CHARACTER_NAME`、sample ではプレースホルダー）と server 側の `SPACE_SLUG` | 導入時に必ず実設定へ自分の名前・キャラクター名を書く（「名前の設定」参照） |
| `client/src/config.sample.ts` / `server/src/config.sample.ts` | 実設定のテンプレート（プレースホルダー入り、git 対象） | 実名は書かない。項目を増減するときだけ |

名前は `config.ts` から各ファイルへ引数で渡されるため、`prompts.ts` や `lines.ts` に実名を直接書く必要はありません。

## 多言語対応（日本語／英語）

表示言語は端末の言語設定（`navigator.languages` / `navigator.language`）で判定します。先頭の言語が `ja` で始まれば日本語、それ以外は英語で、UI 文言・定型セリフ・AI 返答（プロンプト）・実行中作業の表示文言がすべてその言語に切り替わります。

国の情報は取得していません。位置情報からの国判定や逆ジオコーディングは行わず、言語判定に位置は使いません（現在地を使うのは天気の取得だけです）。

文言の編集場所は次のとおりです。

- `client/src/i18n.ts` — 言語判定と UI 文言辞書（日本語版・英語版）
- `client/src/lines.ts` — 定型セリフ（日本語版・英語版）
- `server/src/prompts.ts` — AI プロンプト（日本語版・英語版。実行中作業の表示行の言語指定もここ）

表示名（`config.ts` の `USER_NAME` / `CHARACTER_NAME`）は言語で切り替わらず、設定した名前がそのまま表示されます。

## データベース（drizzle）

`drizzle/` のマイグレーションは、新規導入前提で現在のテーブル（`chat_messages` と `task_status`）だけを作る `0001_initial.sql` 1本にスカッシュ済みです。削除済み機能のテーブルを作る SQL は含まれていません。ビルド・公開時に Muse プラットフォーム側がマイグレーションを適用してテーブルを作ります。

既存の DB（`app.db`）を持つ環境で取り込む場合: SQL は `CREATE TABLE IF NOT EXISTS` 形式のため、既にテーブルがある場合はそのまま素通りし、既存のチャット履歴などのデータは保持される想定です。ただしプラットフォーム側のマイグレーション適用判定の仕様次第では想定と異なる動きもありうるため、取り込み前に `app.db` のバックアップを推奨します。


## 依存関係

`three`、`@types/three`、`lucide-react` をはじめ、依存パッケージは npm のバージョン指定（`package.json` の `dependencies` と、間接依存のバージョンを固定する `overrides`）で書かれています。clone 後は通常どおりインストールできます。

ただし `@hatch/space-sdk` だけは例外です。これは Muse プラットフォーム専用の SDK で npm には無く、`package.json` ではローカルパス参照（`file:/opt/hatch/...`）のままになっています。公開・clone して Muse の外でビルドする場合は、この依存を置換する必要があります（サーバーアクション、クライアントの RPC、ビルド設定がこの SDK に依存しています）。

## 3Dモデルの準備

キャラクターの3Dモデルはリポジトリに含まれていません。各自で用意したモデルを、次の場所に置いてください。

- 配置先: `client/src/assets/character.glb`（ファイル名は `character.glb` 固定）
- 形式: GLB（glTF 2.0 バイナリ）

モデルが無い状態でビルドしてもエラーにはならず、空のプレースホルダーが自動で作られて部屋は表示されます。その場合キャラクターは表示されず、画面に配置先の案内が出ます。モデルを置いて再ビルドするとキャラクターが表示されます（プレースホルダーは上書きして構いません）。モデルファイルが壊れていて読めない場合も、同じ案内表示になります。

### モデルの条件

現在のコード（`client/src/room3d.ts`）は、次の条件のモデルを前提にしています。

- 単一メッシュを想定しています。テクスチャ・マテリアル・アニメーションは使われません（コードが全メッシュのマテリアルを、頂点カラー有効の単一マテリアルに差し替えます）。
- 色は頂点カラーで表現してください。頂点属性は `POSITION` / `COLOR_0` / `NORMAL` が必要で、`COLOR_0` が無いと色が出ません。元のテクスチャやマテリアルの色は使われません。
- 軸はモデル座標で `+x` = 正面（顔の向き）、`+y` = 正面から見て右、`+z` = 上です。コードが部屋座標（`+z` = 正面、`+x` = 右、`+y` = 上）へ回転変換します。高さ方向が `+z` で、顔が `+x` を向いていることが必須です。
- 大きさと原点はコードが自動調整します。バウンディングボックスから高さを部屋単位 1.16 にスケールし、水平中心を原点、足裏を `y=0` に合わせるので、モデルの実寸・原点位置は問いません。
- アニメーションは不要です。動きはコード側の全身モーション（歩行・跳ね・座る・寝るなど）で付けます。
- 注意: 頬の発光シェーダーは、正面（`+x` 側）下部の左右にピンクの頂点カラーがあることを前提にしています。その位置にピンクが無いモデルでは、夜間の頬の発光が出ない（または意図しない場所が光る）ことがあります。

## 公開・再配布時の注意

- `client/src/assets/character.glb`（3Dモデル）と `icon.webp`（アイコン）は、部屋の表示に必要なため本体に含まれています。ただし再配布の権利が未確認のため、公開・再配布時は除外し、自作のモデル（上記「3Dモデルの準備」参照）とアイコンに差し替えてください。
- 波音BGMの `client/src/assets/waves.mp3` は CC0 素材（出典は「ライセンス」参照）のため、公開・再配布時もそのまま同梱できます。
- チャット履歴などの実データ（`app.db` など）、監査スクリーンショット（`audits/`）、開発メモ（`DATA-PLAN.md`）はソースとは別に扱い、公開対象に含めないでください。とくに `DATA-PLAN.md` は依頼文・位置情報を含むため公開しないでください。
- 天気は端末の現在地を Open-Meteo へ送って取得します。位置情報の固定値はコードに含まれていません。

## .gitignore の除外対象

実データ・生成物・監査・権利未確認アセットは `.gitignore` で公開対象から分離しています。

- 実データ: `app.db`、`app.db-shm`、`app.db-wal`
- 開発メモ: `DATA-PLAN.md`（依頼文・位置情報を含むため公開しない）
- 監査・ハーネス: `audits/`、`.harness/`
- 依存・生成物: `node_modules/`、`client/dist/`、`server/dist/`、`.space-build/`、`.space-build-cvm/`、`.space-build-cloudflare/`、`.space-build-cloudflare-staging/`、`*.tsbuildinfo*`
- 内部向けファイル: `AGENTS.md`（ビルダー向け作業指示）、`.xmds-icon`
- 機密設定: `.env*`（`.env.example` は除く）
- 実名入りの実設定: `client/src/config.ts`、`server/src/config.ts`（プレースホルダーの `config.sample.ts` は git 対象）
- 権利未確認アセット: `client/src/assets/character.glb`、`icon.webp`（本体機能に必要なため削除はせず、公開時のみ除外して自作のものに差し替える）

## ライセンス

コードは MIT License（`LICENSE`）です。著作権者は RenoGo です。

波音BGM（`client/src/assets/waves.mp3`）はコードとは別に CC0 です。同梱・再配布できます。

- 「Gentle ocean waves fizzing bubbles 2.WAV」by jackmichaelking
- 出典: https://freesound.org/people/jackmichaelking/sounds/610325/
- ライセンス: CC0（パブリックドメイン）。試聴用30秒切り出しから継ぎ目をクロスフェードした約26秒のループ素材として同梱しています
