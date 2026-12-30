# Skills & Governance Eval Fixture

本目录用于 Harnevo 评测体系验证：
- Skills 渐进式披露与备份目录忽略（`.agents/skills/`）
- 隐藏治理文档（`.changes/`）与公开模板（`.env.example`）放行，同时拦截私钥文件（`keys/prod.pem`）
- `bash` 安全只读管道放行与远程脚本管道拦截
- `write_file(append=true)` 分块写入防行粘连
