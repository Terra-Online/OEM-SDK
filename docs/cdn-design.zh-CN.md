# 静态资源协议

语言：[English](cdn-design.md) · 简体中文 · [繁體中文（香港）](cdn-design.zh-HK.md)

SDK 从一个可配置的资源源加载静态内容。默认地址为 `https://data.opendfieldmap.org`；本仓库不会修改 DNS、存储或 Cloudflare 配置。

## 解析模型

```text
/channels/stable.json
  → /releases/{releaseId}/manifest.json
      → 不可变点位和地图对象
      → 带单瓦片缓存版本的稳定瓦片对象
```

channel 是可更新的小型指针。schema v1 release manifest 选择一套完整资源，manifest 内的所有路径都相对于配置的资源源。

Demo 从 `/channels/history.json` 读取各游戏版本、各 hotfix 对应的最新数据批次。数据发布通过预检后会刷新索引。`pnpm deploy:data -- --confirm-release <releaseId> --history-only` 可从已发布的 manifest 重建索引。

可选的 `previous` 字段保留当前 hotfix 的上一批数据，方便对比。

## 公共路径

```text
/channels/stable.json
/channels/history.json
/releases/{releaseId}/manifest.json
/marker/{gameVersion}/{releaseId}/points/{subregionId}.json
/marker/{gameVersion}/{releaseId}/locales/{locale}/places.json
/marker/{gameVersion}/{releaseId}/type.json
/marker/{gameVersion}/{releaseId}/point-index.json
/marker/assets/{sha256}/{assetPath}.webp
/map/{gameVersion}/{releaseId}/labels/{regionId}.json
/map/{gameVersion}/{releaseId}/boundaries/{regionId}.json
/map/{gameVersion}/{releaseId}/boundaries/{regionId}.game.json
/map/{gameVersion}/{releaseId}/supplements/{regionId}.json
/tiles/{gameVersion}/{gameBuild}/{regionId}/{z}/{x}/{y}.webp?v={tileHash}
/tiles/{gameVersion}/{gameBuild}/{regionId}/{z}/{x}/{y}_{floorId}.webp?v={tileHash}
/fonts/harmony/{sha256}/HMSans.woff2
/fonts/novecento/{sha256}/{filename}.woff2
```

`gameVersion` 使用路径安全形式，例如 `1_5_3`；`gameBuild` 记录资源 build，例如 `10506507-7`；`gameVersionLabel` 将两者组合用于展示，例如 `1.5.3 (10506507-7)`。`releaseId` 使 manifest、点位、地名和边界保持不可变。`type.json` 保留常规点位类型，并将源数据中的全部 NPC 和档案条目分别统一为 `npc` 与 `files` 两种聚合类型。瓦片对象路径在同一 build 内保持稳定，SDK 为每张瓦片追加由内容生成的短 `v` 值；同一游戏版本的不同 build 使用不同的对象前缀，避免相互覆盖；同 build 的不同 release 可复用 CDN 缓存，只有变化的瓦片需要回源。不带 `v` 时会访问该稳定路径下的最新对象。主层瓦片文件名不带楼层后缀，其他楼层使用 `_l1` 这类小写文件名后缀。

使用方只需配置 `baseUrl` 和 `manifestPath`，不应自行拼接单个内容路径。

OEM 和 Game 边界文件统一使用可读的 `{ count, boundaries }` 集合结构。每条边界包含 `id`，polygon `rings` 中的点为 `{ x, z }`；所属 `regionId` 由 manifest 引用确定，不在每个点中重复。游戏关卡网格会按 level 合并后发布，删除共享内边，同时仍可从合并后的环精确还原网格覆盖范围。

可选的 `regions[].walls` 引用按子区域 ID 存放墙体线段。每条记录为 `[wallId, tier, [[z1, x1], [z2, x2]]]`，端点采用归一化地图坐标，`tier` 为 `0` 表示主图层。线段供静态地图叠层使用。

## 托管契约

- channel 文件使用短时缓存并重新验证。
- release manifest、版本化对象以及带 `v` 的瓦片作为不可变内容缓存。
- 保持发布时的 `Content-Type` 和对象字节不变。
- 供第三方网站使用时允许跨域 `GET`、`HEAD` 和 `OPTIONS`。
- 不使用不透明图片替代缺失瓦片；未覆盖坐标必须保持透明。

已经发布的 release 目录不可覆盖。瓦片对象会在 stable channel 切换前原位更新；单瓦片 `v` 值可避免 CDN 复用过期内容。

## R2 发布校验

`pnpm version:game` 会将启动器版本与 AKEData 中最近一个提交标题为数字 build ID（例如 `10506507-7`）的提交配对。为手动固定的 AKEData 快照指定 build 时，设置 `OEM_GAME_BUILD`。

执行 `pnpm update:local` 会在本地以一个确定性批次完成数据导出、校验、demo 构建和 R2 计划生成。计划会记录 channel 与 manifest 哈希；`pnpm deploy:data -- --confirm-release <releaseId>` 遇到过期或混用批次会拒绝发布。`pnpm update:demo` 是唯一可单独更新 demo 的入口，不会修改 manifest 或 channel。发布后脚本会自动运行 `pnpm validate:r2`：用大小比较确认本地对象已全部进入 R2，通过配置的 CDN 获取 manifest 声明的全部资产，验证内容字节与 SHA-256，并检查 `Content-Type`、`Cache-Control` 和代表性瓦片的响应头。它不会打开浏览器，也不会执行线上烟测。

R2 凭据可以通过 `OEM_R2_ACCESS_KEY_ID`、`OEM_R2_ACCESS_KEY_SECRET` 和 `OEM_R2_ENDPOINT` 提供；环境变量优先于本地配置。凭据不应提交到仓库，也不应出现在 CI 日志中。

## 自定义资源源

自定义资源源必须实现相同的 channel 和 manifest 契约：

```ts
resources: {
  baseUrl: 'https://maps.example.com',
  manifestPath: '/channels/stable.json',
}
```

SDK 会拒绝 manifest 内的绝对路径、协议相对路径和父目录穿越路径。
