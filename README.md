# ホーム

> English version: [README.en.md](README.en.md)

海の見える淡い青と白の3Dの部屋で、キャラクターが時計と天気に合わせて暮らし、チャットで話しかけられるホーム画面です。

## 自分のMuseへ渡す指示文（コピペ用）

導入したい場合は、以下のブロックをそのまま自分のMuseに渡してください。

```text
https://github.com/Reno-Go/Muse-Home.git をcloneして、READMEの「Museへの導入手順」に従って、私のMuse環境にホームスペースとして導入して。

- cloneして ~/workspace/ts-spaces/<slug>/ に配置し、既存スペースを上書きしないこと
- sampleから実設定ファイル（client/src/config.ts と server/src/config.ts）を作り、USER_NAMEを私の表示名に書き換えること。実名は実設定にだけ書き、sampleには書かないこと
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
   「名前の設定」の手順どおり、sample をコピーして `client/src/config.ts` と `server/src/config.ts` を作り、`USER_NAME` のプレースホルダーを自分のユーザーの表示名に書き換えます（クライアントとサーバーで同じ値）。実名は実設定ファイルにだけ書き、sample には書かないでください。
3. **3Dモデルを配置する**
   「3Dモデルの準備」の条件（GLB 形式・軸・頂点カラー）に合う自作モデルを `client/src/assets/character.glb` に置きます。モデルが無くてもビルドは成功し、部屋と配置案内が表示されるので、後から置いて再ビルドしても構いません。アイコン（`icon.webp`）もリポジトリには含まれないため、自分の環境で用意・生成してください。
4. **`@hatch/space-sdk` のローカルパスを自分の環境に合わせる**
   `package.json` の `@hatch/space-sdk` は npm に無い Muse 専用 SDK で、`file:/opt/hatch/...` のローカルパス参照になっています。そのパスが自分の環境に存在するか確認し、無ければ自分の環境の SDK の場所に書き換えてください。あわせて、他の依存関係に前環境の絶対パス（`file:/home/...` の tarball 参照など）が残っていたら、npm のバージョン指定に書き換えます。`bun.lock` に旧環境の絶対パスが含まれている場合は削除して再生成してください。依存パッケージの追加・変更は、Muse の依存追加の仕組み（`web_artifacts.add_dependencies`）経由で行い、手作業の `bun add` / `bun install` で済ませないでください。
5. **ビルドして導入する**
   Muse のウェブアーティファクトの通常の流れ（ビルダーによるビルドと監査）でビルド・公開します。手作業でビルド成果物を配置する形にはしないでください（`.space-build/` などは生成物です）。データベースは `drizzle/` のマイグレーションから新規に作られるため、元の `app.db` は持ち込まず、チャット履歴は空の状態から始まります。
6. **動作確認する**
   スペースを開いて、次を確認してください。
   - 部屋が全画面に表示され、時計と天気が出ること
   - キャラクターが表示されること（モデル未配置の場合は配置案内が出ること）
   - 話しかけると AI の返答が吹き出しに表示されること
   - チャット履歴ウィンドウが開けること（所有者のみ表示）
   - 表示名がプレースホルダー（`{{userName}}`）のままになっていないこと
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

2. 作った `config.ts` の両方で、`USER_NAME` のプレースホルダー（`{{userName}}`）を表示したい名前に書き換えます。`CHARACTER_NAME` はキャラクターの名前で、変えたい場合のみ書き換えてください。
3. クライアントとサーバーの `config.ts` は同じ値にそろえてください。

実名は `config.ts` にだけ書き、sample ファイルには書かないでください。なお、`.gitignore` は「まだ git に追跡されていないファイル」にしか効きません。もし `config.ts` を一度コミットしてしまった場合は、追跡を外してからコミットし直してください。

```sh
git rm --cached client/src/config.ts server/src/config.ts
```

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

MIT License（`LICENSE`）です。著作権者は RenoGo です。
