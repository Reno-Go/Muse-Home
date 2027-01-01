# ホーム

> English version: [README.en.md](README.en.md)

Muse のホーム画面（TypeScript スペース）。導入は Muse または技術者が行う前提です。

## 導入順序

1. [clone と配置](#1-clone-と配置)
2. [実設定](#2-実設定)
3. [モデルとアイコン（任意）](#3-モデルとアイコン任意)
4. [依存関係とデータベース](#4-依存関係とデータベース)
5. [ビルドと確認](#5-ビルドと確認)
6. [音声（任意）](#6-音声任意)

手順以外: [公開・再配布](#公開再配布) / [ライセンス](#ライセンス)

Muse へ渡す場合:

```text
https://github.com/Reno-Go/Muse-Home.git を clone し、README の「導入順序」1〜5（6 は希望した場合のみ）で導入して。既存スペースを上書きしないこと。確認済み／未確認を分けて報告すること。
```

## 1. clone と配置

```sh
git clone https://github.com/Reno-Go/Muse-Home.git ~/workspace/ts-spaces/<slug>
```

- 既存スペースを上書きしない。
- `space.json` の `slug` と配置先フォルダ名を一致させる。slug を変えると別スペース扱いになる（DB・blobs・VM 側パスが slug に紐づく）。
- `platformVersion` は導入先環境に合わせる。`runtime`／`entry` は変更しない。

## 2. 実設定

```sh
cp client/src/config.sample.ts client/src/config.ts
cp server/src/config.sample.ts server/src/config.ts
```

- 両ファイルの `USER_NAME`／`CHARACTER_NAME` を同じ値に設定する。
- server 側の `SPACE_SLUG` を手順 1 の slug に設定する。
- 実名・実ハッシュは sample に書かない。音声用の設定は[手順 6](#6-音声任意)で行う。

## 3. モデルとアイコン（任意）

- モデル: `client/src/assets/character.glb` に配置。無くてもビルドでき、配置案内が表示される。
- アイコン: `icon.webp` を配置。

モデル仕様:

- 単一メッシュ。`POSITION`／`COLOR_0`／`NORMAL` 必須。テクスチャ・マテリアル・アニメーションは未使用。
- 軸: `+x`=正面、`+y`=正面から見て右、`+z`=上。
- 大きさと原点は自動調整（高さ 1.16、足裏 `y=0`）。
- 頬の発光は、正面下部の左右にあるピンクの頂点カラーを前提とする。

## 4. 依存関係とデータベース

- `@hatch/space-sdk` の `file:` パスを導入先環境に合わせる。
- 他の依存は npm バージョン指定にする。ローカル tarball 指定が残っていれば npm 指定へ戻し、`bun.lock` を再生成する。
- 依存追加は Muse の仕組み（`web_artifacts.add_dependencies`）経由で行う。
- DB は `drizzle/` のマイグレーションから新規作成される。既存 DB を取り込む場合は、先に `app.db` をバックアップする。

## 5. ビルドと確認

- Muse の通常の流れ（ビルダーによるビルドと監査）で公開する。
- 確認: ページ表示、表示名がプレースホルダーでないこと、スマホ幅でレイアウトが崩れていないこと。
- 確認済み／未確認を分けて記録する。

## 6. 音声（任意）

VM 側 TTS を使う場合のみ。TTS 本体・モデル・参照音声は各自で用意する（特定製品は前提にしない）。

hook は、スクリプトを定期実行し、条件を満たした時だけエージェントを起こす Muse の仕組みです。エージェントを起こさない時もスクリプト自体は間隔ごとに実行され、そのまま終了します。ここでは次の2件を使います。

- `home-voice-worker`（5秒間隔、監督）: 音声デーモンの死活確認と再起動、TTS ラッパー／実設定／監視ファイルの変更検知と常駐サービスの再起動、シンボリックリンクの自己修復、hook 定義のずれ検知。通常はエージェントを起こさず、再起動や TTS 復旧の失敗、保険キューの滞留（15秒以上）、定義のずれがあった時だけ起こす。
- `home-tts-keepalive`（300秒間隔、予備）: TTS 常駐サービスの `/health` 確認。応答が無ければラッパーの `--warmup` で起動を試み、3回連続で失敗したらエージェントを起こす。

1. 導入する。

   ```sh
   vm/install.sh --dry-run
   vm/install.sh            # slug は space.json から。異なる場合は --slug <slug>
   ```

2. `~/workspace/scripts/private/home-tts.env`（権限 600、`HOME_TTS_CONFIG` で変更可）に `HOME_TTS_*` を設定する。項目は `vm/home-tts.example.sh` 参照。既存の旧ラッパーが保持された場合は、設定をこのファイルへ移して `install.sh` を再実行する（または `--force`）。
3. `server/src/config.ts` に `TTS_VOICE`／`TTS_INSTRUCTIONS`／`TTS_MODEL`／`TTS_DAEMON_LANGS` と、`install.sh` が出力したハッシュを `VOICE_WORKER_TOKEN_SHA256` に設定し、再ビルドする。トークン自体は書かない。
4. Muse のエージェントに「`hooks.add` 経由で hook を 2 件登録して」と依頼する。登録はエージェント側の操作で、`install.sh` やターミナルからは登録できない。

   - `home-voice-worker`: 定義 `vm/hooks/home-voice-worker.json`、`script` は `vm/hooks/home-voice-worker.launcher.sh` の全文
   - `home-tts-keepalive`: 定義 `vm/hooks/home-tts-keepalive.json`、`script` は `vm/hooks/home-tts-keepalive.launcher.sh` の全文
   - 依頼すると、エージェント内部では次のコールが行われる（`prompt`／`script` は省略表示で、実際は各ファイルの全文。JSON の `script_path`／`enabled`／`version`／`presentation_locale` は渡さない）:

     ```text
     hooks.add({
       id: "home-voice-worker",
       prompt: "<vm/hooks/home-voice-worker.json の prompt 全文>",
       poll_interval_secs: 5,
       script_timeout_secs: 180,
       delivery: [{ surface: "main" }],
       script: "<vm/hooks/home-voice-worker.launcher.sh の全文>",
     })
     hooks.add({
       id: "home-tts-keepalive",
       prompt: "<vm/hooks/home-tts-keepalive.json の prompt 全文>",
       poll_interval_secs: 300,
       script_timeout_secs: 120,
       delivery: [{ surface: "main" }],
       script: "<vm/hooks/home-tts-keepalive.launcher.sh の全文>",
     })
     hooks.dry_run({ id: "home-voice-worker" })
     hooks.enable({ id: "home-voice-worker" })
     hooks.dry_run({ id: "home-tts-keepalive" })
     hooks.enable({ id: "home-tts-keepalive" })
     ```

     既存 hook がある場合は、`hooks.add` の代わりに同じ引数で `hooks.update` を呼ぶ。
   - 登録される `script` はランチャーで、実行のたびにリポジトリ内の `vm/hooks/<id>.sh` を読むため、本体の更新は次回 poll から自動で適用される（再登録不要）。JSON 定義（`prompt`／間隔／タイムアウト）の変更は、監督 hook（`home-voice-worker`）がずれを検知してエージェントを起こし、エージェントが `hooks.update` で再登録する（手作業不要）。ランチャー自体の変更は再登録が必要
5. 確認する。

   ```sh
   ~/workspace/scripts/home-voice-worker.py health
   ~/workspace/scripts/home-tts.sh --warmup
   ```

注意:

- 導入物はリポジトリ内 `vm/` へのシンボリックリンク。編集はリポジトリ側で行い、リポジトリを移動したら `install.sh` を再実行する。
- socket 候補: `HOME_TTS_SOCKET`（`off` で無効）→ 特権モジュールと同じ場所の `home-tts.sock` → スペースルートの `home-tts.sock` → `/tmp/home-tts.sock`。
- トークン・実設定・モデル・参照音声・生成音声を git、ログ、画面、チャットに出さない。

## 公開・再配布

- `character.glb` と `icon.webp` はリポジトリに含まれない。各自用意した素材の権利確認は利用者が行う。
- 実設定、実データ（`app.db*`・`blobs/`）、監査資材、音声資産（モデル・参照音声・生成音声・トークン・socket・キャッシュ）を公開対象に含めない。

## ライセンス

コード: MIT License（`LICENSE`、著作権者 RenoGo）。

波音 BGM（`client/src/assets/waves.mp3`）: CC0。「Gentle ocean waves fizzing bubbles 2.WAV」by jackmichaelking、出典 https://freesound.org/people/jackmichaelking/sounds/610325/
