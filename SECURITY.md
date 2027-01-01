# Security policy / セキュリティ報告

## Report privately

Please keep security findings out of public issues, discussions, pull requests and attachments. This applies to the SDK, QGIS plugin, Spatial, Scene delivery, sample applications and release tooling.

1. On the GitHub repository, open **Security** or **Security and quality**, then select **Report a vulnerability** if available. Follow [GitHub's private reporting instructions](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately).
2. If private reporting is unavailable, use the **Security contact** issue form to request a private channel. Include no technical details or files. Wait for a maintainer to provide a private route before sharing the report.
3. In the private report, include the component, version or commit, affected configuration, expected access, observed impact, and a minimal reproduction using synthetic data. English and Japanese are welcome.

Remove credentials, authorization headers, vault contents, room histories, identifying coordinates and private project files. If a key was exposed, revoke or rotate it promptly. Editing a report does not invalidate an exposed key.

Maintainers should confirm the affected versions privately, coordinate remediation and agree on disclosure timing with the reporter. This project is in development. Please identify the revision you tested. No fixed response time or backport schedule is guaranteed.

## 非公開での報告

SDK、QGIS、Spatial、Scene配信、サンプルや配布処理に関する脆弱性の詳細は、公開Issue、PR、添付ファイルには書かないでください。

1. GitHubのセキュリティ画面から **Report a vulnerability** を選び、非公開で報告してください。
2. 利用できない場合は **Security contact** フォームで非公開窓口の案内だけを依頼してください。技術情報やファイルは公開せず、管理者からの案内をお待ちください。
3. 非公開窓口で対象製品・版、設定、想定権限、影響、合成データを使った最小の再現手順をお知らせください。日本語・英語のどちらでも報告できます。

認証情報、鍵の保存先の内容、共同作業履歴、個人を特定できる座標やQGISプロジェクトは除いてください。漏えいした鍵は失効または再発行してください。[配信CLIの運用手順](tools/scene-delivery/README.md)を参照してください。
