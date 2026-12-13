# 发布与交付检查

源码推送、本机安装、公开发布是三个独立步骤。维护者要求交付公开版本时，必须完成以下检查后再报告完成；未完成的步骤应明确标为未交付，不能用“已更新版本”代替。

1. 锁定打包的完整提交 SHA。同步 macOS 版本／build、Windows package／lockfile 版本，确认工作区未混入私人配置或测试数据。
2. 运行适用回归，保留失败和验证边界。macOS 正式构建、生成及挂载验证 DMG；Windows 使用 `package-windows.yml` 的完整 `ref`，验证实际安装后的应用，不能用源码运行烟测替代。
3. 正常退出本机旧版，备份旧应用及用户 JSON／偏好，安装待发布的正式构建并核对签名、版本、可执行文件 SHA-256 和配置保留情况。系统登记与人工桌面验收分别记录。
4. 暂存并核对两平台文件、`SOURCE_COMMIT.txt` 与 `SHA256SUMS.txt`。准备双语发布说明，说明签名／公证情况和已知限制。
5. 创建指向打包 SHA 的新版本标签与草稿 Release，上传并校验全部附件，再设为最新稳定版。保留旧版本；未经授权不覆盖旧版附件。
6. 用公开未认证下载核对四个附件字节或 SHA-256，核对 GitHub latest、标签提交及包内版本。更新根目录双语下载表、Release 链接、功能可用性说明、Windows README 和本次验收记录后推送。
7. 最后重新核对远端三个 README 链接和公开附件；报告实际可用的下载链接与验证限制。后续仅文档提交可晚于打包 SHA，但必须明确包内应用源码仍对应该打包提交。

## 官网下载与清理

官网中英文页面、静态 HTML、动态链接和 `release.json` 中的安装包、校验文件及源码提交标记一律使用 `https://tcube.gd306.cn/downloads/v<版本号>/<文件名>`，直接返回文件。GitHub Release 作为上游、历史归档和独立备用入口，不能作为官网下载按钮的目标或重定向地址。

安装包按公网 IP 限制单路并发，下载限速为 3 MB/s（每秒 3,000,000 字节）。同一公网 IP 同时请求第二个安装包会收到 HTTP 429。校验文件和源码标记不占用安装包并发名额。

1. 发布后用 `python3 website/refresh-release.py --root website --mirror .build/website/downloads --source <本次已验收的四个附件所在目录>` 刷新仓库内的版本和下载信息。检查变更并提交，二进制文件仅存放于忽略目录。
2. 运行 `TCUBE_SITE_HOST=<授权的 SSH 目标> bash website/deploy.sh`。服务器从 GitHub 同步，核对四个文件的大小、摘要、校验清单和源码标记，并在切换前验证 HTTPS 分段请求。每小时的自动刷新也执行同样的检查。
3. 切换成功后，部署和定时刷新均核对在线首页、发布信息和当前文件，自动删除自有下载目录中受管的旧版本，只保留当前稳定版。更新失败时保留此前能用的下载。禁止连带删除 GitHub 发布、标签、网站部署快照和配置备份。
4. 从公网匿名完整下载双端安装包并复核 SHA-256、`SOURCE_COMMIT.txt`、断点续传、无 JavaScript 回退链接和旧版本清理结果。验收与恢复见 [官网运维文档](../website/README.md)。

常用命令：

```bash
git rev-parse HEAD
bash scripts/build-app.sh
bash scripts/build-dmg.sh --skip-build
bash scripts/verify-dmg.sh
gh workflow run package-windows.yml -f ref=<full-commit-sha>
gh release view --json tagName,isDraft,isPrerelease,assets,targetCommitish
git diff --check
```

没有可用凭据或验证失败时，应说明阻塞事实，保留可审查的安装包和日志，不将未验证的附件作为交付结果。
