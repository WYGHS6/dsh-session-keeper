# dsh-session-keeper 本地构建

以下步骤在仓库根目录执行。使用 Node.js 24、pnpm 10.28.2 和项目锁文件。开发依赖匹配 DSH 0.2.2-rc.5。无需配置模型密钥，也无需从桌面客户端复制依赖

```powershell
pnpm install --frozen-lockfile --ignore-scripts --strict-peer-dependencies
pnpm run build
pnpm run typecheck
pnpm test
node scripts\pack-release.mjs
```

## 构建与校验

1. `scripts/build-all.mjs` 构建 Host、从源码生成声明、读取 `seed/` 中的协议模板并同步回收站接口。然后打包客户端、内联 CSS 并执行基础校验。清空产物的全新目录先运行构建，因为客户端类型检查依赖已生成的声明
2. `pnpm run typecheck` 依次检查后端、前端和构建工具。保留原有的严格检查。工作区与会话模型来自对应版本的 DSH SDK。回收站存储记录的 ID 不能替代当前注册的会话 ID
3. `pnpm test` 在本地执行全部离线回归，显式选择当前构建的插件。服务端测试仅使用临时模拟会话。客户端测试会挂载打包产物，核对真实序列化规则和插槽参数
4. `scripts/pack-release.mjs` 检查根清单与发布清单版本一致后，创建独立暂存目录，并核验 `dist/dsh-session-keeper-<版本>.tgz`。不会安装、推送或发布插件

## 手工验收

- 在独立的 Web 测试配置中安装同一个 tgz，创建两个工作区。保持已有会话打开，在另一分类点「＋」，确认原会话没有被移走
- 置顶后切换归档筛选，拖动同组内的项目再切回全部。检查隐藏项顺序、当前行和键盘焦点
- 仅对合成的会话测试删除、筛选、预览和按批次恢复。验证未匹配筛选时无全局清理入口，失效批次不会打开另一份记录

## 构建依赖与调试

- 开发环境明确锁定 `@deepseek-ai/schemastery@3.19.0`，与桌面 DSH 附带版本及 `dsh-settings` 的要求一致。保留 `pnpm-lock.yaml` 以便复现测试环境
- 开发阶段用 `@deepseek-ai/dsh-invariants@0.1.5-rc.2` 提供兼容 Cordis 4.1.0 的类型。锁定前已对比 0.2.0-rc.2，两者的 `lib/types/index.d.ts` 和 `lib/index.js` 逐字节相同。发行包仍按原有可选 peer 契约运行
- `scripts/client-css.ts` 使用 Lightning CSS 生成作用域类名和样式，构建器按模块顺序收集最终 CSS。内联步骤保留原有行数，JS 源码映射保持启用。构建自动验证四个函数的源码位置和五个样式模块的加载行为

## 已知边界

- 会话预览只保留所需的末尾消息。统计和解析仍需读取并解压记录文件
