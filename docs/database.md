# 翻页听本地数据库

数据库使用 `expo-sqlite`，文件为 `outline-listen.db`。原件、封面和生成的音频是 APP 私有目录中的文件，SQLite 保存其路径或 URI。应用通过 `openAppDatabase()` 共用已初始化的连接，迁移以 `PRAGMA user_version` 记录版本。目前版本为 2。

## 表与字段

除另有说明，时间均为 Unix 毫秒，时长和播放位置均为毫秒。业务实体使用应用分配的字符串 ID。`ordinal`、`page_number`、`source_page_number` 和循环轮次从 1 起，`clip_index` 从 0 起。

| 表 | 字段及用途 |
|---|---|
| `documents` | `id`、`title`、`kind`（`pdf`、`markdown`、`images`）、`cover_uri`、`page_count`、`created_at`、`updated_at`。尚未获取总页数时 `page_count` 为 0。 |
| `source_files` | `id`、`document_id`、`ordinal`、`original_name`、`local_uri`、`mime_type`、`byte_size`。多图按导入顺序编号，每个文件保留自己的原件路径。 |
| `document_pages` | `id`、`document_id`、`source_file_id`、`page_number`、`source_page_number`、`status`、`recognition_version`、`recognizer`、`last_error`。多图各自的文件内页号是 1。Markdown 用一张逻辑页，按章节和段落定位。 |
| `chapters` | `id`、`document_id`、`parent_id`、`page_id`、`title`、`depth`、`sort_order`。`page_id` 指向章节起始页，解析目录时可先留空。 |
| `paragraphs` | `id`、`document_id`、`page_id`、`chapter_id`、`kind`、`sort_order`、`manual_sort_order`、`original_text`、`corrected_text`、`recognition_version`、`text_revision`、`requires_review`、`is_active`。`kind` 覆盖标题、正文、列表项、表格行、引用、代码及其他内容。 |
| `source_regions` | `id`、`paragraph_id`、`recognition_version`、`sort_order`、`x`、`y`、`width`、`height`、`confidence`、`origin`。坐标以原始可视页面左上角为原点，相对宽高归一至 0–1，同一段落可关联多个区域。`origin` 为 `pdf` 表示 PDF 文字层，为 `ocr` 表示图像识别结果，`NULL` 表示来源待确认。 |
| `import_tasks` | `id`、`document_id`、`page_id`、`kind`、`status`、`priority`、`attempt_count`、`run_token`、`lease_expires_at`、`checkpoint`、`last_error`、`created_at`、`updated_at`。每书一个 `inspect`，每页一个 `recognize_page`。 |
| `audio_cache` | `id`、`paragraph_id`、`text_revision`、`synthesis_key`、`clip_index`、`clip_count`、`local_uri`、`byte_size`、`duration_ms`、`created_at`、`last_used_at`。相同段落版本、合成参数和切片序号仅保留一条。 |
| `playback_records` | 每书一条。`document_id`、`chapter_id`、`page_id`、`paragraph_id` 保存当前位置。`text_revision`、`synthesis_key`、`clip_index`、`position_ms` 定位当时的音频。`speed`、`scope_kind`、`scope_chapter_id`、`scope_page_id`、`start_paragraph_id`、`end_paragraph_id` 保存播放范围。`repeat_total`、`repeat_current`、`phase` 保存循环和播放状态。旧记录的 `recitation_enabled`、`pause_ms`、`remaining_pause_ms` 保留在表结构，新进度写入 0。`updated_at` 用于最近收听排序。 |
| `bookmarks` | `id`、`document_id`、`start_paragraph_id`、`end_paragraph_id`、`label`、`created_at`。单段收藏只有起点，范围收藏有结束段落。 |
| `settings` | `key`、`value`。存储播放偏好和书籍播放内容版本，业务层负责值的编码和校验。 |
| `pending_file_deletions` | `local_uri`、`queued_at`。提交数据库变更后按此表清理文件，路径唯一，重复入队幂等。 |

## 迁移和事务

从版本 1 升级到版本 2 时，SQLite 为 `source_regions` 增加可空的 `origin` 字段。旧区域的来源初始为 `NULL`，应用在准备朗读时按需核对来源。区域置信度只表示识别引擎对结果的把握程度。

构建 23 起已有版本 2 的库首次打开时，通过 `cleanup:qwen3-tts-22` 标记一次性移除 `qwen3-tts-*` 的缓存索引。触发器把对应文件排入删除队列。资料、校正、书签和播放记录保持原样。构建 25 的序号与首句共用一个切片，换声或合成策略改变后从原段落起读。构建 26 按分句后的朗读文字判断段落是否包含新增的六个词，仅对命中的段落更新合成键。其他音频仍可复用，无需迁移表结构。

构建 27 给音频缓存键追加 `:eq1`，播放记录继续使用原来的时间轴和播放计划键。每次准备一段时优先读取新键。仅有同一正文、版本、音色和切片的旧缓存时，从旧 WAV 读取样本，均衡后写入独立新文件。在一次事务中写入新记录并删除旧记录，触发器将旧文件加入待删队列。提交后只清理本次退役的旧路径，不触碰其他待删文件。转换失败回滚后仍可用旧缓存重试。已更新的片段不重复均衡。

构建 28 的播放计划使用 `prosody-v12`，缓存键末尾使用 `:eq2`。读音不变的片段可直接从 `:eq1` 增量处理，或从更早的原始音频补做完整均衡。列表、字母和读法变化的数字按新规则准备。相同内容版本、相同音色且读音不变时，上一版的单轮播放进度仍可定位至原毫秒位置。读音或片段发生变化时从原段落开头继续。

构建 29 的计划使用 `prosody-v13`，PDF 全书内容键包含 `pdf-main-text-v3`，避免使用过滤规则变更前的队列索引。连续六位及以上数字、连字符后跟数字和本次补充的词组用 v13 重新合成。其余段落保留既有版本选择和 `:eq2`，无需清空书架缓存。上版 v12 单轮定位在文字版本及音色相同、未经过拼接或标签处理且不涉及新读法时保留段内位置，受影响的段落从段首恢复。表结构和原文不变。

构建 30 的 iOS 播放计划与音频缓存使用 `apple-zh-v1`，键中包含片段上限、性别、系统声音标识和音质等级。派生段落仍附加正文散列。iOS 避免从旧模型或其他音质取音频，首次使用新声音时按需生成。单轮播放跨引擎或音色升级时从原段落开头恢复，相同声音且文本及版本一致时允许恢复段内位置。旧缓存保留供用户在设置中清理。库表、原件、识别文字和校正记录不变。Android 沿用构建 29 的键。

构建 31 在 iOS 的 `settings` 中以 `apple-voice-choices` 保存一个 JSON 对象，`female` 和 `male` 各自可选，值为系统声音标识。未设置的性别使用自动选择。系统移除声音后保留原选择，暂时使用该性别的可用声音。手动选择自动模式时移除相应字段。默认性别仍由 `listen-options` 保存。播放和缓存按实际解析到的声音标识及音质区分，试听不落库。无需迁移表结构。

每次建立连接时先开启外键检查，数据库使用 WAL。迁移在 `BEGIN IMMEDIATE` 中按版本递增执行，版本号随该事务提交。迁移失败会回滚，遇到更高版本时拒绝打开。应用应使用 `withAppTransaction()` 串行执行同一连接上的关联写入，事务任务内继续使用收到的连接。事务任务避免嵌套调用该方法。跨文档关系受复合外键约束，书籍删除级联清理所属业务行。

Expo 的 `withExclusiveTransactionAsync()` 会另开连接。对新连接须在事务外开启外键检查，才可用它执行关联写入。[Expo SQLite 文档](https://docs.expo.dev/versions/latest/sdk/sqlite/#executing-pragma-queries)

## 页面和识别任务

- 页状态为 `pending`、`processing`、`recognized`、`blank`、`failed`。`recognized` 需要至少一条有效段落，`blank` 仅用于确认会保留为无朗读内容的空页。无法判断是否空白时标为 `failed` 并保存错误。播放遍历按页号处理 `pending`、`processing`、`failed` 和缺少页记录的情况，等待解析或用户处理。
- `inspect` 获取页数并建立页记录。逐页任务按 `priority` 降序及 `created_at` 升序领取，先提交领取状态，再让识别引擎读取文件。在事务内写 `running`、递增 `attempt_count`、生成 `run_token` 和 `lease_expires_at`，并将相应页置为 `processing`。进展可写入 `checkpoint`，长任务续期时验证当前 `run_token`。
- 任务状态为 `queued`、`running`、`completed`、`failed`、`cancelled`。重启后将租约已过期的 `running` 恢复为 `queued`，同时重置对应的 `processing` 页并清空租约。失败重试及用户取消按同一任务 ID 更新状态。领取任务和提交结果都校验当前状态。提交结果先核对 `run_token`，然后将段落、坐标、页面版本及任务结束状态放在同一个事务内写入。已经成功的页只有用户主动重识别时才再次处理。
- 段落 ID 在首次建立时分配，段落顺序、文字、合成参数和切片变化时沿用。播放顺序按 `page_number`、`coalesce(manual_sort_order, sort_order)` 和 `id` 排序。应用使用 `coalesce(corrected_text, original_text)` 获取校正后的正文。
- 页 `recognition_version` 在结果成功保存时递增，段落与坐标记录各自来自哪次识别。重识别以在原图中的区域和文本对应关系匹配既有段落，更新识别文字、坐标版本和机器排序字段，保留该段的 `corrected_text`、`manual_sort_order` 和 ID。新段落获得新 ID。对无法可靠匹配但带有手动校正、排序、收藏或断点的旧段保留记录并标为 `requires_review`。对可确认移除且没有人工修订或业务引用的段落可置 `is_active = 0`。更新匹配段落用 `UPDATE`，避免替换整行。

## 音频和播放恢复

- `synthesis_key` 由引擎、音色、语言、影响输出的语音设置、文本规范化及切片算法版本组成。播放器的倍速与合成参数分别保存。音色或算法改变时按新参数查找切片，旧键仍可供其他配置复用。仅当有效朗读文本发生变化时，触发器才递增该段 `text_revision`，删除对应缓存记录并将文件加入清理队列。外键拒绝过期合成任务写回旧版本切片。
- 合成文件写入完成后，事务写入切片数据；任一组切片只有 `clip_count` 个完整序号且文件可读时才视为可播放。清理缓存时删 `audio_cache` 行并处理待删队列，播放器持有或预备的路径须等释放后再清理。
- 全书起点在 `settings` 的 `playback-plan:<documentId>` 与 `recent-playback` 中随选择范围保存。`scope.startPage` 和可选的 `scope.startParagraphId` 表示起点，`playback_records` 中的当前页与段落表示已经听到的位置。未开播的预准备不改写旧记录。倍速可在原生会话中更新，不变更音频缓存键。
- `scope_kind` 为 `book`、`chapter`、`page`、`paragraph` 或 `custom`。单段范围保存 `start_paragraph_id`，自定义范围保存起止段落 ID 并可跨页。业务层按当前朗读顺序验证范围可用性。`repeat_total = NULL` 表示无限循环。旧版 `waiting` 断点恢复到原段开头。重新启动只恢复位置与配置，由用户开始播放。若缓存已清理则按原参数重新准备，段落文字或合成参数变化时从该段起始重新播放。

## 文件与数据库一致性

- 原件复制至 APP 私有目录后，再在同一个数据库事务内登记书籍、原件和需要的解析任务。文件生成路径采用唯一 ID。写入失败时清理新复制文件，恢复时核对 APP 管理目录与持久化路径引用，清理复制完成但尚未提交的文件。核对须避开正在导入的路径。
- 删除书籍时，原件、封面和缓存的路径随数据库级联删除入队。替换封面和清理缓存也记录旧路径。数据库提交后才删除文件，删除完成或文件已经缺失时再移除待删行。删除失败保留待删行，供重启或后续清理重试。应用仅在自己的私有目录中清理路径，各次写入使用独立路径。

## 验证

在 `mobile` 目录运行 `node --disable-warning=ExperimentalWarning --test tests/database.test.ts`。测试通过 Node 内置 SQLite 加载与移动端相同的迁移，验证外键、迁移回滚、页状态、校正、缓存版本和文件删除排队。
