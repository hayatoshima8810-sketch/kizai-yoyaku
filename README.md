# 機材予約システム（鳥人間チーム向け）

ローラー台やリカンベントなどのトレーニング機材を、**スマホのWeb画面** と **Discordのスラッシュコマンド** から予約できるシステムです。
Cloudflare Workers と Cloudflare D1（データベース）の **無料プラン** で動きます。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/hayatoshima8810-sketch/kizai-yoyaku)

詳しい導入手順は [docs/導入手順書.pdf](docs/導入手順書.pdf) を見てください。

## できること

| 機能 | Web | Discord |
|---|---|---|
| 予約（15分単位。時間帯と何日先までかは設定で変更） | 空き枠をタップ／「＋予約」 | `/予約` |
| 二重予約の防止 | ○ | ○ |
| パイロット優先（パイロット以外の予約を上書きし、相手にDMで通知） | 「パイロット優先で上書き予約する」 | `/予約 … 上書き:True` |
| 予約状況の確認 | 日付ごとの時間表 | `/予約状況` |
| 自分の予約の確認・キャンセル | 「自分の予約」タブ | `/自分の予約`、`/キャンセル` |
| 練習時間の記録（記録の修正／今月・今年度・累計の合計） | 「自分の予約」タブで修正 | `/練習時間` で合計 |
| 毎朝8:00に当日の予約をチャンネルへ投稿（予約者にメンション） | ― | 自動 |
| 機材の追加・名前変更・停止・再開 | ― | `/機材管理`（サーバー管理権限のある人） |

- ログインは Discord アカウントで行います。**チームのDiscordサーバーのメンバーだけ** が使えます。
- パイロットかどうかは Discord の **ロール** で判定します（毎年ロールを付け替えるだけ）。
- 練習時間は「終わった予約の時間」をそのまま記録します。実際と違えば「自分の予約」タブで直せます。
- 他の人の練習時間は表示しません（ランキング機能はありません）。

## 必要なもの（すべて無料）

- Discordサーバー（自分が管理者であること）
- GitHub アカウント
- Cloudflare アカウント（https://dash.cloudflare.com/sign-up 、クレジットカード不要）

## 導入の流れ（所要時間 30〜60分）

1. **Discordアプリを作る**：https://discord.com/developers/applications → New Application。
   次の5つを控えます：Application ID、Public Key（General Information）、Client Secret（OAuth2 → Reset Secret）、
   Botトークン（Bot → Reset Token）、DiscordサーバーID（開発者モードでサーバー名を右クリック → IDをコピー）。
2. **上の「Deploy to Cloudflare」ボタンを押す**：GitHubとCloudflareでログインし、控えた値を入力して「作成してデプロイ」。
   データベースは自動で作られます。終わると `https://kizai-yoyaku.<あなたのサブドメイン>.workers.dev` のURLが出ます。
3. **導入確認ページを開く**：`<公開URL>/setup` を開くと、設定がそろっているか ✅／❌ で表示されます。
4. **DiscordにURLを貼る**：確認ページに出る2つのURLを、Developer Portal の
   General Information → **Interactions Endpoint URL** と、OAuth2 → **Redirects** に貼って保存します。
5. **Botをサーバーに招待する**：確認ページの「招待リンクを開く」から。
6. **もう一度 `/setup` を開く**：Discordのコマンドが自動で登録されます（Discordアプリを再起動すると表示）。
7. **機材を登録する**：Discordで `/機材管理 追加 名前:ローラー台` のように登録します。
8. チームの人に公開URLを案内して完了です。

## 設定値

Deployボタンの画面で入力します。あとから Cloudflare の管理画面（Workers & Pages → kizai-yoyaku → 設定 → 変数とシークレット）でも変更できます。

| 名前 | 必須 | 内容 |
|---|---|---|
| `DISCORD_APP_ID` | ○ | Application ID |
| `DISCORD_PUBLIC_KEY` | ○ | Public Key |
| `DISCORD_GUILD_ID` | ○ | DiscordサーバーID |
| `DISCORD_CLIENT_SECRET` | ○ | Client Secret（**シークレット**として登録） |
| `DISCORD_BOT_TOKEN` | ○ | Botトークン（**シークレット**として登録） |
| `TEAM_NAME` |  | チーム名（画面の題名に使う） |
| `PLACE` |  | 機材の場所（予約完了メッセージに表示） |
| `OPEN_TIME` / `CLOSE_TIME` |  | 予約できる時間帯（初期値 7:30〜22:30、15分単位） |
| `ADVANCE_DAYS` |  | 何日先まで予約できるか（初期値 14） |
| `INITIAL_EQUIPMENT` |  | 最初に登録する機材（カンマ区切り。初回だけ使われる） |
| `PILOT_ROLE_IDS` |  | パイロットのロールID（複数はカンマ区切り） |
| `ADMIN_ROLE_IDS` |  | 他人の予約を取り消せる管理者のロールID |
| `REMINDER_CHANNEL_ID` |  | 毎朝8:00に当日の予約を流すチャンネルID |
| `NOTIFY_CHANNEL_ID` |  | 上書きされた人にDMが届かない時の予備チャンネルID |

- Botトークンと Client Secret は **他人に見せたり、GitHubに書いたりしないでください**。漏れたら Developer Portal で作り直します。
- GitHub のリポジトリを編集して再公開する場合は、`wrangler.toml` の `[vars]` も実際の値に合わせてください（空のままだと管理画面の値が上書きされることがあります）。

## データベースを日本の近くに移す（任意）

データベースは最初に作られた場所に置かれます。`/setup` の「データベースの場所」が `APAC` 以外のときは、
画面の表示が少し遅くなります（1回の表示で0.2秒ほど）。**予約がまだ入っていないうちなら**、次の手順で移せます。

1. Cloudflare の管理画面 → **ストレージとデータベース（Storage & Databases）→ D1** → **データベースを作成（Create Database）**。名前は `kizai-yoyaku-db-apac`、場所（Location）は **Asia-Pacific** を選ぶ。
2. **Workers & Pages → kizai-yoyaku → 設定（Settings）→ バインディング（Bindings）** で `DB` を開き、いま作ったデータベースに変えて保存する。
3. `<公開URL>/setup` を開き、「データベースの場所：APAC」と出れば完了です（表は自動で作られます）。
   機材は `/機材管理 追加` で登録し直してください。
4. あとで GitHub から再公開したときに元のデータベースに戻ってしまった場合は、`wrangler.toml` の `[[d1_databases]]` に
   `database_id = "新しいデータベースのID"` を書き足してください（IDはD1の画面に出ています）。

## 自分のPCから公開する（上級者向け）

Deployボタンを使わず、Windows の PowerShell から公開することもできます（Node.js 22 以上が必要）。

```powershell
npm install
npx wrangler login
npx wrangler deploy                              # データベースは自動で作られます
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put DISCORD_BOT_TOKEN
```

`npm` で「スクリプトの実行が無効」と出たら `npm.cmd install` のように `.cmd` を付けて実行してください。

## 開発者向け

```powershell
npm test            # 自動テスト（Node.js 22.5 以上）
```

ローカルで動かすときは `.dev.vars` を作り、`DEV_MODE=1` と `SESSION_SECRET=適当な文字列` を書いて `npm run dev` を実行し、
`http://localhost:8787/dev/login?admin=1` を開くと Discord なしでログインできます（`DEV_MODE` は localhost でしか効きません。本番には設定しないでください）。

| ファイル | 役割 |
|---|---|
| `src/index.js` | 入口。Web画面・API・導入確認ページ・毎朝の通知 |
| `src/page.html` | Web画面（1ファイル） |
| `src/discord.js` | Discordのスラッシュコマンドと通知 |
| `src/reservations.js` | 予約の作成・上書き・キャンセル・練習時間 |
| `src/equipment.js` | 機材の追加・名前変更・停止 |
| `src/db.js` | データベースの表の自動作成 |
| `src/config.js` | 時間帯などの設定の読み込み |
| `src/auth.js` / `src/roles.js` | Discordログインとロールの判定 |

## ライセンス

MIT License（[LICENSE](LICENSE)）。自由に使い、改造して構いません。
