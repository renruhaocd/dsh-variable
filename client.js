/**
 * dsh-variable — Client half.
 *
 * Registers the Settings page 「变量配置」: a global group plus one group per
 * workspace, each with its own enable switch. The Host owns validation,
 * workspace lookup and persistence; this module edits local drafts and posts
 * complete groups. Import and export use the browser's file pickers; export
 * calls the Host for a complete document, including secret plaintext, only when
 * the user explicitly asks to save it.
 *
 * A secret's value never reaches the browser: the Host sends `value: null` and
 * `masked: true`, the row shows dots, and an untouched row is posted back with
 * `value: null`, which the Host reads as "keep the stored value". A secret the
 * user has just typed is kept in the page's state for the save, but the list
 * still shows dots, so nothing typed is displayed in clear text before or after
 * a save.
 */

window.__ModuleLoader__.load({
  id: 'dsh-variable',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useRef, useState } = React;

    const NS = 'dsh-variable';
    const API = '/api/dsh-variable/variables';
    const EXPORT_API = '/api/dsh-variable/export';
    const IMPORT_API = '/api/dsh-variable/import';
    const TYPES = ['string', 'number', 'boolean', 'secret'];
    const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
    const NUMBER_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
    const DEFAULT_LIMITS = {
      maxVariables: 100,
      maxGroups: 100,
      nameMaxLength: 64,
      valueMaxLength: 4000,
      descriptionMaxLength: 200,
      workspaceIdMaxLength: 128,
      workspaceNameMaxLength: 256,
      importMaxLength: 2000000,
    };
    const PAGE_SIZE = 10;

    const CSS = `
.dshv-root { display: flex; flex-direction: column; gap: 10px; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 1.5; max-height: calc(100vh - 240px); }
.dshv-root > :not(.dshv-list-scroll):not(.dshv-mask) { flex: none; }
.dshv-list-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding-right: 4px; }
.dshv-title { margin: 0; font-size: 16px; font-weight: 600; }
.dshv-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.dshv-heading-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; flex: none; }
.dshv-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; }
.dshv-banner { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md, 8px); padding: 8px 12px; background: var(--dsw-alias-bg-layer-1); font-size: 13px; }
.dshv-banner[data-kind="error"] { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.dshv-banner[data-kind="ok"] { border-color: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-state-success-primary); }
.dshv-banner[data-kind="warn"] { border-color: var(--dsw-alias-state-warn-primary); }
.dshv-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dshv-group-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dshv-group-label { font-size: 13px; color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.dshv-select.dshv-group-select { width: auto; min-width: 180px; max-width: min(360px, 100%); flex: 0 1 auto; }
.dshv-group-panel { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md, 8px); padding: 8px 12px; background: var(--dsw-alias-bg-layer-1); display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.dshv-group-panel[data-enabled="false"] .dshv-group-title { opacity: 0.65; }
.dshv-group-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1 1 220px; }
.dshv-group-title-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.dshv-group-title { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshv-group-tag { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; padding: 0 8px; white-space: nowrap; flex: none; }
.dshv-group-actions { display: flex; align-items: center; gap: 8px; flex: none; flex-wrap: wrap; }
.dshv-group-switch-wrap { display: flex; align-items: center; gap: 8px; flex: none; font-size: 13px; color: var(--dsw-alias-label-secondary); }
.dshv-group-note { font-size: 12px; color: var(--dsw-alias-label-secondary); }
.dshv-group-note[data-kind="warn"] { color: var(--dsw-alias-state-warn-primary); }
.dshv-search-bar { display: flex; align-items: center; gap: 8px; }
.dshv-search { width: min(320px, 100%); }
.dshv-pager { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.dshv-page-info { font-size: 13px; color: var(--dsw-alias-label-secondary); }
.dshv-dirty { font-size: 12px; color: var(--dsw-alias-state-warn-primary); }
.dshv-count { font-size: 12px; color: var(--dsw-alias-label-secondary); margin-left: auto; }
.dshv-btn { height: 32px; padding: 0 12px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border-radius: var(--dsw-radius-md, 6px); font-size: 14px; font-family: inherit; cursor: pointer; }
.dshv-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.dshv-btn[data-variant="primary"] { background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); border-color: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); color: var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-base)); }
/* Inverse the fill and text on hover so the label stays legible on both save buttons. */
.dshv-btn[data-variant="primary"]:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.dshv-btn[data-variant="danger"] { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.dshv-btn:disabled { opacity: 0.4; cursor: default; }
.dshv-btn:focus-visible, .dshv-switch:focus-visible, .dshv-input:focus-visible, .dshv-select:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); outline-offset: 2px; }
.dshv-btn-compact { padding: 0 10px; }
.dshv-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
/* One variable is exactly two rows: name, value and actions; then the description. */
.dshv-row { border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md, 8px); padding: 8px 12px; background: var(--dsw-alias-bg-layer-1); display: grid; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: "name name actions" "desc desc desc" "error error error"; column-gap: 12px; row-gap: 2px; align-items: center; }
.dshv-row[data-enabled="false"] .dshv-name { opacity: 0.6; }
.dshv-cell { display: flex; align-items: center; gap: 6px; min-width: 0; }
.dshv-row > .dshv-cell-name { grid-area: name; }
.dshv-row > .dshv-cell-actions { grid-area: actions; justify-content: flex-end; gap: 8px; }
.dshv-row > .dshv-cell-desc { grid-area: desc; }
.dshv-row-error { grid-area: error; }
.dshv-name { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshv-type { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; padding: 0 8px; white-space: nowrap; flex: none; }
.dshv-desc { flex: 1 1 auto; min-width: 0; font-size: 12px; color: var(--dsw-alias-label-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshv-desc-empty { opacity: 0.5; }
.dshv-error { font-size: 12px; color: var(--dsw-alias-state-error-primary); }
.dshv-switch { width: 36px; height: 20px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2)); background: var(--dsw-alias-state-idle-primary); position: relative; cursor: pointer; padding: 0; flex: none; }
.dshv-switch[aria-checked="true"] { background: var(--dsw-alias-state-success-primary); border-color: var(--dsw-alias-state-success-primary); }
.dshv-switch-thumb { position: absolute; top: 1px; left: 1px; width: 16px; height: 16px; border-radius: 50%; background: var(--dsw-alias-switch-thumb, var(--dsw-alias-bg-base)); transition: transform 120ms ease; }
.dshv-switch[aria-checked="true"] .dshv-switch-thumb { transform: translateX(16px); }
.dshv-switch:disabled { opacity: 0.4; cursor: default; }
.dshv-mask { position: fixed; inset: 0; z-index: 1000; background: rgba(0, 0, 0, 0.45); display: flex; align-items: center; justify-content: center; padding: 16px; }
.dshv-dialog { width: min(560px, 100%); max-height: 90vh; overflow: auto; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 8px); padding: 16px; background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); display: flex; flex-direction: column; gap: 12px; box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25); }
.dshv-dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dshv-dialog-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.dshv-dialog-close { width: 28px; height: 28px; flex: none; padding: 0; }
/* The dialog is four rows: a tight label column and a full-width content column. */
.dshv-form-grid { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 8px; row-gap: 8px; align-items: center; }
.dshv-form-label { grid-column: 1; font-size: 13px; color: var(--dsw-alias-label-secondary); white-space: nowrap; text-align: right; }
.dshv-form-row { grid-column: 2; display: flex; align-items: center; gap: 8px; min-width: 0; }
.dshv-form-row > .dshv-input, .dshv-form-row > .dshv-cell { flex: 1 1 auto; min-width: 0; }
.dshv-form-row > .dshv-select { flex: 1 1 auto; width: auto; min-width: 0; }
.dshv-form-row > .dshv-form-type { width: 96px; flex: none; }
.dshv-form-row > .dshv-form-name { flex: 1 1 auto; }
.dshv-form-row > .dshv-btn[data-variant="primary"] { width: 96px; flex: none; min-width: 0; padding: 0 8px; }
.dshv-form-row > .dshv-form-reveal { width: 96px; flex: none; padding: 0 8px; }
.dshv-form-row[data-testid="row-actions"] { justify-content: flex-end; }
.dshv-form-errors { display: flex; flex-direction: column; gap: 2px; }
.dshv-readonly { flex: 1 1 auto; min-width: 0; height: 32px; line-height: 30px; box-sizing: border-box; padding: 0 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md, 6px); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dshv-input, .dshv-select { height: 32px; width: 100%; min-width: 0; box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 6px); padding: 0 8px; font-size: 14px; font-family: inherit; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.dshv-input { flex: 1 1 auto; }
.dshv-change-list { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--dsw-alias-label-primary); }
.dshv-change-more { font-size: 13px; color: var(--dsw-alias-label-secondary); }
.dshv-empty { color: var(--dsw-alias-label-secondary); font-size: 13px; border: 1px dashed var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md, 8px); padding: 16px; text-align: center; }
.dshv-issues { margin: 4px 0 0; padding-left: 18px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
`;

    const DICTIONARIES = {
      zh: {
        nav: '变量配置',
        title: '变量配置',
        hint: '每次请求前读取当前会话所属工作区与默认分组中已启用的变量并写入系统提示；保存后立即生效，无需重启。',
        modeNote: '极简模式和对话模式不注入变量；敏感值仅在编辑弹窗中按需读取，导出文件则包含敏感变量明文。',
        loading: '正在加载变量…',
        loadFailed: '加载变量失败（{status}），请确认插件已启用后重试。',
        empty: '当前分组还没有变量。点击「新增变量」添加第一条。',
        import: '导入',
        export: '导出',
        exporting: '导出中…',
        importing: '导入中…',
        globalGroup: '全局（默认）',
        workspaceGroup: '工作区分组',
        groupSelectLabel: '选择分组',
        newWorkspaceGroup: '新建工作区分组',
        newGroupTitle: '新建工作区分组',
        newGroupHint: '选择一个已有工作区，分组名称与工作区相同；每个工作区只能创建一个分组。',
        groupWorkspaceLabel: '工作区',
        groupWorkspacePlaceholder: '请选择工作区',
        noWorkspaces: '没有可以新建分组的工作区。',
        groupLimitReached: '分组数量已达上限（{max} 个）。',
        createGroup: '新建分组',
        deleteGroup: '删除分组',
        deleteGroupTitle: '删除分组',
        deleteGroupQuestion: '确定删除工作区分组「{name}」及其中的 {count} 条变量吗？',
        deleteGroupHint: '确认后该分组会从当前配置中移除，仍需点击「保存」才会持久化；取消或按 Esc 保留分组。',
        confirmDeleteGroup: '确认删除分组',
        groupEnabled: '启用分组',
        groupEnabledFor: '启用分组 {name}',
        groupDisabledNote: '分组已停用：组内变量均不会注入，单个变量的开关保持不变。',
        groupMissingNote: '该工作区当前不存在：配置已保留，但不会生效。',
        groupUnavailableSuffix: '（工作区不存在）',
        unnamedWorkspace: '未命名工作区',
        importConfirmTitle: '合并导入',
        importConfirmText: '将把导入文件「{name}」追加合并到当前变量配置：保留现有分组和变量，导入的分组开关会更新匹配的分组。',
        importConfirmReplace: '同名变量以导入文件为准（值、类型、说明和启用状态都会更新）；文件中没有的现有变量不会被删除，新的变量会追加到所属分组。',
        importConfirmUnsaved: '当前尚未保存的修改会先被放弃，随后保存合并结果。',
        confirmImport: '确认合并导入',
        imported: '已完成合并导入，新的变量配置已保存并立即生效。',
        importFailed: '导入失败，未能确认结果；当前配置未被修改，请重试。',
        importReadFailed: '读取所选文件失败。',
        importTooLarge: '导入文件过大，无法读取。',
        exportNeedsSave: '请先保存或放弃未保存的修改，再导出。',
        exportTitle: '导出变量',
        exportDialogHint: '确认文件名后，将打开系统目录选择器，由你选择保存文件夹；文件会写到所选目录，包含全部变量和敏感变量明文。',
        exportFilenameLabel: '文件名',
        chooseExportDirectory: '选择目录并导出',
        exportFilenameInvalid: '文件名不合法：请填写不含路径分隔符的文件名，最长 200 个字符。',
        exported: '已导出到「{name}」。文件包含敏感变量明文，请妥善保管。',
        downloaded: '当前环境不支持自选保存位置，已将「{name}」保存到浏览器默认下载目录。文件包含敏感变量明文，请妥善保管。',
        exportFailed: '导出失败，未生成文件。',
        changeGroupAdded: '新建工作区分组「{group}」',
        changeGroupRemoved: '删除分组「{group}」',
        changeGroupEnabled: '切换分组「{group}」的启用状态',
        add: '新增变量',
        searchPlaceholder: '搜索变量名或描述',
        searchLabel: '搜索变量名或描述',
        searchClear: '清空搜索',
        searchEmpty: '没有匹配的变量。',
        pageInfo: '第 {page} / {pages} 页（共 {count} 条）',
        prevPage: '上一页',
        nextPage: '下一页',
        closeDialog: '关闭',
        createTitle: '新增变量',
        save: '保存',
        saving: '保存中…',
        discard: '放弃修改',
        confirmDiscard: '确认放弃',
        discardTitle: '放弃修改',
        discardQuestion: '确定放弃以下修改吗？放弃后将恢复为已保存的配置。',
        discardMore: '… 还有 {count} 项修改',
        changeAdded: '新增「{name}」（{type}）',
        changeRemoved: '删除「{name}」',
        changeModified: '修改「{name}」：{fields}',
        changeValue: '值',
        changeDescription: '说明',
        changeEnabled: '启用状态',
        changeType: '类型',
        fieldJoin: '、',
        retry: '重试',
        unsaved: '有未保存的修改',
        saveBlocked: '请先完成或取消上面的表单，再保存。',
        saved: '已保存，后续请求将使用新的变量配置。',
        saveFailed: '保存失败（{status}）。',
        saveUnconfirmed: '保存结果未确认，已重新读取当前配置；你的修改仍保留在列表中，请核对后再试。',
        edit: '编辑',
        remove: '删除',
        confirmRemove: '确认删除',
        removeTitle: '删除变量',
        removeQuestion: '确定删除变量「{name}」吗？保存后才会生效。',
        removeCancel: '取消',
        cancel: '取消',
        formHint: '确认后还需点击「保存」才生效。',
        addTitle: '新增变量',
        editTitle: '编辑变量',
        enabled: '启用',
        enabledFor: '启用 {name}',
        editFor: '编辑 {name}',
        removeFor: '删除 {name}',
        nameLabel: '名称',
        typeLabel: '类型',
        valueLabel: '值',
        descLabel: '说明（可选）',
        dialogName: '名称：',
        dialogValue: '值：',
        dialogDesc: '说明：',
        namePlaceholder: '例如 project_name',
        valuePlaceholder: '变量值',
        descPlaceholder: '告诉模型这个变量什么时候用',
        secretKeep: '留空表示保留原值',
        secretLoading: '正在读取敏感值…',
        secretLoadFailed: '读取敏感值失败，留空表示保留原值。',
        secretRenamed: '改名后需要重新填写敏感变量的值',
        secretMasked: '•'.repeat(10),
        reveal: '显示',
        hide: '隐藏',
        boolChoose: '请选择',
        count: '{count} / {max} 条',
        'type.string': '字符串',
        'type.number': '数字',
        'type.boolean': '布尔',
        'type.secret': '敏感',
        issuesTitle: '以下变量未能加载，已跳过；保存后这些条目会被移除：',
        loadErrorTitle: '已保存的变量配置无法读取：',
        'err.invalid_entry': '变量条目格式不正确。',
        'err.invalid_name': '变量名称不合法：只能使用字母、数字、下划线、点和连字符，且不能以数字或符号开头。',
        'err.name_too_long': '变量名称最长 {max} 个字符。',
        'err.duplicate_name': '变量名称重复：同一分组内的变量名称只能出现一次。',
        'err.invalid_type': '不支持的变量类型。',
        'err.empty_value': '变量值不能为空。',
        'err.invalid_number': '变量值不是有效的数字。',
        'err.invalid_boolean': '布尔变量的值只能是 true 或 false。',
        'err.value_too_long': '变量值最长 {max} 个字符。',
        'err.description_too_long': '变量说明最长 {max} 个字符。',
        'err.too_many_variables': '分组中的变量数量超过上限 {max} 条。',
        'err.stored_invalid': '已保存的变量配置不是有效的配置格式，请重新保存。',
        'err.stored_too_long': '已保存的变量配置过长，已忽略。',
        'err.stored_unreadable': '读取变量配置失败。',
        'err.invalid_group': '分组格式不正确。',
        'err.missing_global': '缺少默认分组。',
        'err.duplicate_group': '分组重复：同一工作区只能有一个分组，默认分组也只能有一个。',
        'err.too_many_groups': '分组数量超过上限 {max} 个。',
        'err.invalid_workspace_id': '工作区标识不合法。',
        'err.group_name_too_long': '分组名称最长 {max} 个字符。',
        'err.invalid_group_enabled': '分组启用状态必须是布尔值。',
        'err.invalid_json': '导入文件不是有效的 JSON。',
        'err.unsupported_format': '导入文件不是 dsh-variable 导出的配置文件。',
        'err.unsupported_version': '不支持的配置文件版本。',
        'err.import_too_large': '导入文件不能超过 {max} 个字符。',
      },
      en: {
        nav: 'Variables',
        title: 'Variables',
        hint: 'Enabled variables in the default group and the current session\'s workspace group are added to the system prompt before every request; saving applies immediately with no restart.',
        modeNote: 'Minimal and Chat modes do not inject variables; secret values are fetched only when their edit dialog opens, and exported files contain secret plaintext.',
        loading: 'Loading variables…',
        loadFailed: 'Loading variables failed ({status}); check that the plugin is enabled and try again.',
        empty: 'This group has no variables yet. Click Add variable to create the first one.',
        import: 'Import',
        export: 'Export',
        exporting: 'Exporting…',
        importing: 'Importing…',
        globalGroup: 'Global (default)',
        workspaceGroup: 'Workspace group',
        groupSelectLabel: 'Select group',
        newWorkspaceGroup: 'New workspace group',
        newGroupTitle: 'New workspace group',
        newGroupHint: 'Choose an existing workspace; the group has the same name, and each workspace can have only one group.',
        groupWorkspaceLabel: 'Workspace',
        groupWorkspacePlaceholder: 'Choose a workspace',
        noWorkspaces: 'No workspace is available for a new group.',
        groupLimitReached: 'The group limit ({max}) has been reached.',
        createGroup: 'Create group',
        deleteGroup: 'Delete group',
        deleteGroupTitle: 'Delete group',
        deleteGroupQuestion: 'Delete workspace group "{name}" and its {count} variable(s)?',
        deleteGroupHint: 'After confirmation the group is removed from this page; click Save to persist the deletion. Cancel or press Esc to keep it.',
        confirmDeleteGroup: 'Delete group',
        groupEnabled: 'Enable group',
        groupEnabledFor: 'Enable group {name}',
        groupDisabledNote: 'Group disabled: none of its variables are injected, while each variable keeps its own switch state.',
        groupMissingNote: 'This workspace does not currently exist: its configuration is retained but will not take effect.',
        groupUnavailableSuffix: ' (workspace missing)',
        unnamedWorkspace: 'Unnamed workspace',
        importConfirmTitle: 'Merge import',
        importConfirmText: 'Import file "{name}" will be appended and merged into the current variable configuration: existing groups and variables are kept, while imported group switches update matching groups.',
        importConfirmReplace: 'For matching variable names the imported variable wins (value, type, description and enabled state are updated). Existing variables absent from the file are kept, and new variables are appended to their group.',
        importConfirmUnsaved: 'Unsaved edits in this page will be discarded before the merged result is saved.',
        confirmImport: 'Merge import',
        imported: 'Merge import completed. The merged configuration was saved and applies immediately.',
        importFailed: 'Import failed and its result could not be confirmed; the current configuration was not changed. Try again.',
        importReadFailed: 'The selected file could not be read.',
        importTooLarge: 'The selected file is too large to read.',
        exportNeedsSave: 'Save or discard unsaved edits before exporting.',
        exportTitle: 'Export variables',
        exportDialogHint: 'Confirm the filename, then choose a destination folder in the system directory picker. The file is written to the selected folder and contains all variables, including secret plaintext.',
        exportFilenameLabel: 'Filename',
        chooseExportDirectory: 'Choose folder and export',
        exportFilenameInvalid: 'Invalid filename: use a name without path separators and at most 200 characters.',
        exported: 'Exported to "{name}". The file contains secret plaintext; keep it safe.',
        downloaded: 'This environment cannot choose a save location, so "{name}" was saved to the browser downloads folder. The file contains secret plaintext; keep it safe.',
        exportFailed: 'Export failed; no file was written.',
        changeGroupAdded: 'Add workspace group "{group}"',
        changeGroupRemoved: 'Remove group "{group}"',
        changeGroupEnabled: 'Toggle group "{group}" enabled state',
        add: 'Add variable',
        searchPlaceholder: 'Search name or description',
        searchLabel: 'Search variable name or description',
        searchClear: 'Clear search',
        searchEmpty: 'No matching variables.',
        pageInfo: 'Page {page} / {pages} ({count} total)',
        prevPage: 'Previous',
        nextPage: 'Next',
        closeDialog: 'Close',
        createTitle: 'Add variable',
        save: 'Save',
        saving: 'Saving…',
        discard: 'Discard changes',
        confirmDiscard: 'Confirm discard',
        discardTitle: 'Discard changes',
        discardQuestion: 'Discard the following changes? The saved configuration will be restored.',
        discardMore: '… and {count} more changes',
        changeAdded: 'Add "{name}" ({type})',
        changeRemoved: 'Delete "{name}"',
        changeModified: 'Change "{name}": {fields}',
        changeValue: 'value',
        changeDescription: 'description',
        changeEnabled: 'enabled state',
        changeType: 'type',
        fieldJoin: ', ',
        retry: 'Retry',
        unsaved: 'Unsaved changes',
        saveBlocked: 'Finish or cancel the form above before saving.',
        saved: 'Saved. Later requests use the new variable configuration.',
        saveFailed: 'Saving failed ({status}).',
        saveUnconfirmed: 'The save could not be confirmed and the current configuration was re-read; your changes are still in the list, so check them and try again.',
        edit: 'Edit',
        remove: 'Delete',
        confirmRemove: 'Confirm delete',
        removeTitle: 'Delete variable',
        removeQuestion: 'Delete the variable "{name}"? The change is applied when you save.',
        removeCancel: 'Cancel',
        cancel: 'Cancel',
        formHint: 'Click Save to apply the change.',
        addTitle: 'Add variable',
        editTitle: 'Edit variable',
        enabled: 'Enabled',
        enabledFor: 'Enable {name}',
        editFor: 'Edit {name}',
        removeFor: 'Delete {name}',
        nameLabel: 'Name',
        typeLabel: 'Type',
        valueLabel: 'Value',
        descLabel: 'Description (optional)',
        dialogName: '名称：',
        dialogValue: '值：',
        dialogDesc: '说明：',
        namePlaceholder: 'for example project_name',
        valuePlaceholder: 'Variable value',
        descPlaceholder: 'Tell the model when this variable applies',
        secretKeep: 'Leave empty to keep the stored value',
        secretLoading: 'Reading the secret value…',
        secretLoadFailed: 'Reading the secret value failed; leave it empty to keep the stored value.',
        secretRenamed: 'A renamed secret needs its value entered again',
        secretMasked: '•'.repeat(10),
        reveal: 'Show',
        hide: 'Hide',
        boolChoose: 'Choose',
        count: '{count} / {max}',
        'type.string': 'String',
        'type.number': 'Number',
        'type.boolean': 'Boolean',
        'type.secret': 'Secret',
        issuesTitle: 'These variables could not be loaded and were skipped; saving removes them:',
        loadErrorTitle: 'The stored variable configuration could not be read:',
        'err.invalid_entry': 'The variable entry is malformed.',
        'err.invalid_name': 'Invalid variable name: use letters, digits, underscore, dot or hyphen, and do not start with a digit or symbol.',
        'err.name_too_long': 'A variable name may hold at most {max} characters.',
        'err.duplicate_name': 'Duplicate variable name: every name may appear only once in a group.',
        'err.invalid_type': 'Unsupported variable type.',
        'err.empty_value': 'The variable value cannot be empty.',
        'err.invalid_number': 'The variable value is not a valid number.',
        'err.invalid_boolean': 'A boolean variable must be true or false.',
        'err.value_too_long': 'A variable value may hold at most {max} characters.',
        'err.description_too_long': 'A variable description may hold at most {max} characters.',
        'err.too_many_variables': 'A group holds more than the {max} variables allowed.',
        'err.stored_invalid': 'The stored variable configuration is not in a valid format; save it again.',
        'err.stored_too_long': 'The stored variable configuration is too long and was ignored.',
        'err.stored_unreadable': 'Reading the variable configuration failed.',
        'err.invalid_group': 'The variable group is malformed.',
        'err.missing_global': 'The default group is missing.',
        'err.duplicate_group': 'Duplicate group: a workspace may have only one group, and there may be only one default group.',
        'err.too_many_groups': 'There are more than the {max} groups allowed.',
        'err.invalid_workspace_id': 'The workspace id is invalid.',
        'err.group_name_too_long': 'A group name may hold at most {max} characters.',
        'err.invalid_group_enabled': 'A group enable flag must be a boolean.',
        'err.invalid_json': 'The import file is not valid JSON.',
        'err.unsupported_format': 'The import file was not exported by dsh-variable.',
        'err.unsupported_version': 'Unsupported configuration file version.',
        'err.import_too_large': 'An import file may hold at most {max} characters.',
      },
    };

    /** Localize one Host issue by its code, falling back to the Host's own text. */
    function issueText(t, item) {
      const key = `err.${item?.code}`;
      const maxima = {
        name_too_long: DEFAULT_LIMITS.nameMaxLength,
        value_too_long: DEFAULT_LIMITS.valueMaxLength,
        description_too_long: DEFAULT_LIMITS.descriptionMaxLength,
        too_many_variables: DEFAULT_LIMITS.maxVariables,
        too_many_groups: DEFAULT_LIMITS.maxGroups,
        group_name_too_long: DEFAULT_LIMITS.workspaceNameMaxLength,
        import_too_large: DEFAULT_LIMITS.importMaxLength,
      };
      const localized = t(key, {
        max: maxima[item?.code] ?? DEFAULT_LIMITS.maxVariables,
      });
      return localized === key ? (item?.message ?? item?.code ?? '') : localized;
    }

    /** The list model: the Host's view plus a `masked` flag for stored secrets. */
    function toList(variables) {
      return (Array.isArray(variables) ? variables : []).map((item) => ({
        name: typeof item?.name === 'string' ? item.name : '',
        type: TYPES.includes(item?.type) ? item.type : 'string',
        value: item?.masked === true ? '' : typeof item?.value === 'string' ? item.value : '',
        description: typeof item?.description === 'string' ? item.description : '',
        enabled: item?.enabled !== false,
        masked: item?.masked === true,
      }));
    }

    /** The wire shape: an untouched secret posts `value: null`, meaning "keep". */
    function toWire(list) {
      return list.map((item) => ({
        name: item.name,
        type: item.type,
        value: item.masked ? null : item.value,
        description: item.description,
        enabled: item.enabled,
      }));
    }

    function workspaceGroupId(workspaceId) {
      return `ws:${workspaceId}`;
    }

    /** The group model: default plus workspace groups, with masked secret rows. */
    function toGroups(rawGroups, fallbackVariables) {
      const source = Array.isArray(rawGroups) && rawGroups.length > 0
        ? rawGroups
        : [{ id: 'global', kind: 'global', enabled: true, available: true, variables: fallbackVariables }];
      const groups = source.map((item) => {
        const kind = item?.kind === 'global' || item?.id === 'global' ? 'global' : 'workspace';
        if (kind === 'global') {
          return {
            id: 'global', kind, name: '', enabled: item?.enabled !== false, available: true,
            variables: toList(item?.variables),
          };
        }
        const workspaceId = typeof item?.workspaceId === 'string'
          ? item.workspaceId
          : typeof item?.id === 'string' && item.id.startsWith('ws:') ? item.id.slice(3) : '';
        return {
          id: workspaceGroupId(workspaceId),
          kind,
          workspaceId,
          name: typeof item?.name === 'string' ? item.name : '',
          enabled: item?.enabled !== false,
          available: item?.available !== false,
          variables: toList(item?.variables),
        };
      });
      if (!groups.some((group) => group.kind === 'global')) {
        groups.unshift({ id: 'global', kind: 'global', name: '', enabled: true, available: true, variables: [] });
      }
      return groups;
    }

    function toWireGroups(groups) {
      return groups.map((group) => (group.kind === 'global'
        ? { id: 'global', kind: 'global', enabled: group.enabled, variables: toWire(group.variables) }
        : {
          id: group.id,
          kind: 'workspace',
          workspaceId: group.workspaceId,
          name: group.name,
          enabled: group.enabled,
          variables: toWire(group.variables),
        }));
    }

    /** Whether a re-read group configuration equals what was submitted. */
    function sameGroups(serverGroups, submittedGroups) {
      if (serverGroups.length !== submittedGroups.length) return false;
      return serverGroups.every((group, index) => {
        const other = submittedGroups[index];
        if (group.kind !== other.kind || Boolean(group.enabled) !== Boolean(other.enabled)) return false;
        if (group.kind === 'workspace') {
          if (group.workspaceId !== other.workspaceId) return false;
        }
        return sameList(group.variables, other.variables);
      });
    }

    function groupDisplayName(t, group) {
      if (group.kind === 'global') return t('globalGroup');
      return group.name.trim() === '' ? t('unnamedWorkspace') : group.name;
    }

    /** Whether a re-read list equals what was submitted. */
    function sameList(serverList, submitted) {
      if (serverList.length !== submitted.length) return false;
      return serverList.every((item, index) => {
        const other = submitted[index];
        if (item.name !== other.name || item.type !== other.type || item.enabled !== other.enabled) return false;
        if (item.description.trim() !== other.description.trim()) return false;
        return item.masked ? other.value === null : item.value.trim() === other.value.trim();
      });
    }

    /** Case-insensitive fuzzy match on name and description: every token must appear. */
    function matchesSearch(item, query) {
      const tokens = String(query ?? '').trim().toLowerCase().split(/\s+/u).filter(Boolean);
      if (tokens.length === 0) return true;
      const haystack = `${item?.name ?? ''} ${item?.description ?? ''}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    }

    /**
     * Summarize what changed between the saved list and the local list.
     *
     * One entry per variable (added, removed, or the fields that changed). The
     * text never includes a value, so a secret stays masked in the summary.
     */
    function describeChanges(savedGroups, currentGroups, t) {
      const changes = [];
      const currentById = new Map(currentGroups.map((group) => [group.id, group]));
      const savedIds = new Set(savedGroups.map((group) => group.id));
      for (const baseGroup of savedGroups) {
        const group = currentById.get(baseGroup.id);
        const groupName = groupDisplayName(t, baseGroup);
        if (group === undefined) {
          changes.push(t('changeGroupRemoved', { group: groupName }));
          continue;
        }
        if (Boolean(baseGroup.enabled) !== Boolean(group.enabled)) {
          changes.push(t('changeGroupEnabled', { group: groupName }));
        }
        const label = (name) => (baseGroup.kind === 'global' ? name : `${groupName} / ${name}`);
        const currentByName = new Map(group.variables.map((item) => [item.name, item]));
        const savedNames = new Set(baseGroup.variables.map((item) => item.name));
        for (const base of baseGroup.variables) {
          const current = currentByName.get(base.name);
          if (current === undefined) {
            changes.push(t('changeRemoved', { name: label(base.name) }));
            continue;
          }
          const fields = [];
          if (base.type !== current.type) fields.push(t('changeType'));
          // A stored secret is masked in the saved list; any revealed edit that
          // is committed back without changes is stored as still masked.
          const valueChanged = base.masked === true ? current.masked !== true : base.value !== current.value;
          if (valueChanged) fields.push(t('changeValue'));
          if ((base.description ?? '') !== (current.description ?? '')) fields.push(t('changeDescription'));
          if (Boolean(base.enabled) !== Boolean(current.enabled)) fields.push(t('changeEnabled'));
          if (fields.length > 0) {
            changes.push(t('changeModified', { name: label(base.name), fields: fields.join(t('fieldJoin')) }));
          }
        }
        for (const item of group.variables) {
          if (!savedNames.has(item.name)) {
            changes.push(t('changeAdded', { name: label(item.name), type: t(`type.${item.type}`) }));
          }
        }
      }
      for (const group of currentGroups) {
        if (!savedIds.has(group.id)) changes.push(t('changeGroupAdded', { group: groupDisplayName(t, group) }));
      }
      return changes;
    }

    function exportTimestamp(date = new Date()) {
      const pad = (value) => String(value).padStart(2, '0');
      return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
        + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
    }

    /** Mirror the Host's filename rule before asking for a directory. */
    function normalizeExportName(value) {
      let name = String(value ?? '').trim();
      if (name === '' || name === '.' || name === '..' || name.length > 200) return null;
      if (/[<>:"/\\|?*\u0000-\u001f]/u.test(name)) return null;
      if (!/\.json$/iu.test(name)) name += '.json';
      return name;
    }

    /** Last-resort download when the browser cannot show a save-location picker. */
    function downloadTextFile(text, name) {
      if (typeof document === 'undefined' || typeof Blob === 'undefined'
        || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
        throw new Error('download unavailable');
      }
      const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      link.rel = 'noopener';
      link.style.display = 'none';
      document.body?.appendChild?.(link);
      link.click();
      link.remove?.();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 0);
    }

    /**
     * Validate one draft row before it joins the list; mirrors the Host's rules.
     *
     * @returns {object} one message per offending field; empty when the row is valid.
     */
    function validateDraft(t, draft, list, limits) {
      const errors = {};
      const name = draft.name.trim();
      if (name === '' || !NAME_PATTERN.test(name)) errors.name = t('err.invalid_name');
      else if (name.length > limits.nameMaxLength) errors.name = t('err.name_too_long', { max: limits.nameMaxLength });
      else if (list.some((item, index) => index !== draft.index && item.name === name)) errors.name = t('err.duplicate_name');

      if (!TYPES.includes(draft.type)) errors.type = t('err.invalid_type');

      const value = draft.value.trim();
      const keepsSecret = draft.type === 'secret' && draft.keepValue && value === '';
      if (keepsSecret && draft.mode === 'edit' && name !== draft.originalName) {
        errors.value = t('secretRenamed');
      } else if (!keepsSecret) {
        if (value === '') errors.value = t('err.empty_value');
        else if (value.length > limits.valueMaxLength) errors.value = t('err.value_too_long', { max: limits.valueMaxLength });
        else if (draft.type === 'number' && (!NUMBER_PATTERN.test(value) || !Number.isFinite(Number(value)))) {
          errors.value = t('err.invalid_number');
        } else if (draft.type === 'boolean' && value !== 'true' && value !== 'false') {
          errors.value = t('err.invalid_boolean');
        }
      }

      if (draft.description.trim().length > limits.descriptionMaxLength) {
        errors.description = t('err.description_too_long', { max: limits.descriptionMaxLength });
      }
      return errors;
    }

    function NavIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('path', { d: 'M5.5 2.5C4 2.5 3.5 3.2 3.5 4.2v1.6c0 .8-.4 1.3-1.2 1.6v.2c.8.3 1.2.8 1.2 1.6v1.6c0 1 .5 1.7 2 1.7' }),
      h('path', { d: 'M10.5 2.5c1.5 0 2 .7 2 1.7v1.6c0 .8.4 1.3 1.2 1.6v.2c-.8.3-1.2.8-1.2 1.6v1.6c0 1-.5 1.7-2 1.7' }),
      h('path', { d: 'M8 6v4' }));
    }

    function VariablesPage({ t }) {
      const [status, setStatus] = useState('loading');
      const [groups, setGroups] = useState([]);
      const [baselineGroups, setBaselineGroups] = useState([]);
      const [workspaces, setWorkspaces] = useState([]);
      const [selectedGroupId, setSelectedGroupId] = useState('global');
      const [issues, setIssues] = useState([]);
      const [loadError, setLoadError] = useState(null);
      const [loadFailure, setLoadFailure] = useState(null);
      const [limits, setLimits] = useState(DEFAULT_LIMITS);
      const [draft, setDraft] = useState(null);
      const [dirty, setDirty] = useState(false);
      const [saving, setSaving] = useState(false);
      const [notice, setNotice] = useState(null);
      const [rowErrors, setRowErrors] = useState({});
      const [confirmRemove, setConfirmRemove] = useState(null);
      const [confirmDiscard, setConfirmDiscard] = useState(false);
      const [deleteGroupTarget, setDeleteGroupTarget] = useState(null);
      const [groupDialog, setGroupDialog] = useState(null);
      const [pendingImport, setPendingImport] = useState(null);
      const [exportDialog, setExportDialog] = useState(null);
      const [search, setSearch] = useState('');
      const [page, setPage] = useState(1);
      const mounted = useRef(true);
      const addRef = useRef(null);
      const nameRef = useRef(null);
      const dialogRef = useRef(null);
      const confirmCancelRef = useRef(null);
      const discardCancelRef = useRef(null);
      const deleteGroupCancelRef = useRef(null);
      const groupCancelRef = useRef(null);
      const importCancelRef = useRef(null);
      const exportCancelRef = useRef(null);
      const exportNameRef = useRef(null);
      const fileInputRef = useRef(null);
      const noticeRef = useRef(null);

      const exporting = exportDialog?.busy === true;
      const activeGroup = groups.find((group) => group.id === selectedGroupId)
        ?? groups.find((group) => group.kind === 'global')
        ?? groups[0];
      const activeGroupId = activeGroup?.id ?? 'global';
      const list = activeGroup?.variables ?? [];
      const ungroupedWorkspaces = workspaces.filter((workspace) => !groups.some(
        (group) => group.kind === 'workspace' && group.workspaceId === workspace.id,
      ));

      useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
      }, []);

      const focus = (ref) => {
        try { ref.current?.focus?.(); } catch { /* a detached control simply keeps focus where it is */ }
      };

      const applyServer = useCallback((data) => {
        if (!mounted.current) return;
        const fresh = toGroups(data?.groups, data?.variables);
        setGroups(fresh);
        setBaselineGroups(fresh);
        setSelectedGroupId((current) => (fresh.some((group) => group.id === current) ? current : 'global'));
        setWorkspaces((Array.isArray(data?.workspaces) ? data.workspaces : [])
          .filter((workspace) => typeof workspace?.id === 'string' && workspace.id !== '')
          .map((workspace) => ({
            id: workspace.id,
            title: typeof workspace.title === 'string' ? workspace.title : '',
          })));
        setIssues(Array.isArray(data?.issues) ? data.issues : []);
        setLoadError(data?.loadError ?? null);
        if (data?.limits !== null && typeof data?.limits === 'object') {
          setLimits({ ...DEFAULT_LIMITS, ...data.limits });
        }
        setRowErrors({});
        setConfirmRemove(null);
        setDeleteGroupTarget(null);
        setLoadFailure(null);
        setStatus('ready');
      }, []);

      const load = useCallback(async () => {
        setStatus('loading');
        try {
          const response = await fetch(API, { credentials: 'same-origin', cache: 'no-store' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          applyServer(await response.json());
          if (mounted.current) {
            // A fresh read replaces the local list, so nothing is left unsaved.
            setDirty(false);
            setConfirmRemove(null);
            setConfirmDiscard(false);
          }
        } catch (error) {
          if (!mounted.current) return;
          setLoadFailure(t('loadFailed', { status: error?.message ?? 'network' }));
          setStatus('error');
        }
      }, [applyServer, t]);

      useEffect(() => { load(); }, [load]);

      // An opened form takes focus so it is never below the fold.
      const draftKey = draft === null ? 'closed' : `${draft.mode}:${draft.index}:${draft.groupId}`;
      useEffect(() => {
        if (draft !== null) focus(nameRef);
      }, [draftKey]);

      // Escape closes the dialog; focus stays inside it while it is open.
      // Guard the DOM APIs so the client module also loads in a non-browser test harness.
      useEffect(() => {
        if (draft === null || typeof document === 'undefined') return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeDraft();
          } else if (event.key === 'Tab' && dialogRef.current !== null && typeof dialogRef.current.querySelectorAll === 'function') {
            const focusable = dialogRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)');
            if (focusable.length === 0) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      }, [draft]);

      // The delete confirmation is its own dialog: Escape cancels it and the
      // cancel button takes focus when it opens.
      useEffect(() => {
        if (confirmRemove === null) return undefined;
        focus(confirmCancelRef);
        if (typeof document === 'undefined') return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setConfirmRemove(null);
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      }, [confirmRemove]);

      // The discard confirmation is a dialog too: Escape cancels it and the
      // cancel button takes focus when it opens.
      useEffect(() => {
        if (!confirmDiscard) return undefined;
        focus(discardCancelRef);
        if (typeof document === 'undefined') return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setConfirmDiscard(false);
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      }, [confirmDiscard]);

      useEffect(() => {
        if (deleteGroupTarget === null) return undefined;
        focus(deleteGroupCancelRef);
        if (typeof document === 'undefined') return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setDeleteGroupTarget(null);
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      }, [deleteGroupTarget]);

      // The new-group chooser and the merge-import confirmation are dialogs
      // too: Escape cancels them and their cancel button takes focus.
      useEffect(() => {
        if (groupDialog === null) return undefined;
        focus(groupCancelRef);
        if (typeof document === 'undefined') return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setGroupDialog(null);
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      }, [groupDialog]);

      useEffect(() => {
        if (pendingImport === null) return undefined;
        focus(importCancelRef);
        if (typeof document === 'undefined') return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && pendingImport.loading !== true) {
            event.preventDefault();
            event.stopPropagation();
            setPendingImport(null);
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      }, [pendingImport]);

      useEffect(() => {
        if (exportDialog === null) return undefined;
        focus(exportNameRef);
        if (typeof document === 'undefined') return undefined;
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && exportDialog.busy !== true) {
            event.preventDefault();
            event.stopPropagation();
            setExportDialog(null);
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      }, [exportDialog]);

      const openAdd = () => {
        setNotice(null);
        setConfirmRemove(null);
        setDraft({
          mode: 'add', groupId: activeGroupId, index: -1, originalName: '', name: '', type: 'string',
          value: '', description: '',
          enabled: true, keepValue: false, reveal: false, errors: {}, originalMasked: false, originalSecret: null,
        });
      };

      const openEdit = (index) => {
        const item = list[index];
        setNotice(null);
        setConfirmRemove(null);
        const draftBase = {
          mode: 'edit', groupId: activeGroupId, index, originalName: item.name, name: item.name, type: item.type,
          value: item.masked ? '' : item.value,
          description: item.description, enabled: item.enabled,
          keepValue: item.masked, reveal: false, errors: {},
          secretLoading: item.masked === true, secretError: null,
          originalMasked: item.masked === true, originalSecret: null,
        };
        setDraft(draftBase);
        if (item.masked !== true) return;
        // The list never carries a secret. Ask for this one value only when the
        // user opens it for editing, so the field shows dots and can be revealed.
        const stillEditing = (current) => current !== null && current.mode === 'edit'
          && current.groupId === activeGroupId && current.index === index && current.originalName === item.name;
        const revealQuery = `?reveal=${encodeURIComponent(item.name)}&group=${encodeURIComponent(activeGroupId)}`;
        fetch(`${API}${revealQuery}`, { credentials: 'same-origin', cache: 'no-store' })
          .then(async (response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            if (data?.ok !== true || typeof data.value !== 'string') throw new Error('bad reveal');
            if (!mounted.current) return;
            setDraft((current) => (stillEditing(current) && current.secretLoading === true && current.value === ''
              ? { ...current, value: data.value, keepValue: false, secretLoading: false, secretError: null, originalSecret: data.value }
              : current));
          })
          .catch(() => {
            if (!mounted.current) return;
            setDraft((current) => (stillEditing(current)
              ? { ...current, secretLoading: false, secretError: t('secretLoadFailed') }
              : current));
          });
      };

      const closeDraft = () => {
        setDraft(null);
        focus(addRef);
      };

      const commitDraft = () => {
        const errors = validateDraft(t, draft, list, limits);
        if (Object.keys(errors).length > 0) {
          setDraft({ ...draft, errors });
          return;
        }
        const keptEmptySecret = draft.type === 'secret' && draft.keepValue && draft.value.trim() === '';
        // A stored secret that was revealed for editing and left unchanged stays
        // masked in the local list, so the discard summary sees no value change.
        const unchangedStoredSecret = draft.mode === 'edit' && draft.originalMasked === true
          && draft.type === 'secret' && typeof draft.originalSecret === 'string'
          && draft.value === draft.originalSecret;
        const keepsSecret = keptEmptySecret || unchangedStoredSecret;
        const entry = {
          name: draft.name.trim(),
          type: draft.type,
          value: keepsSecret ? '' : draft.value.trim(),
          description: draft.description.trim(),
          enabled: draft.enabled,
          masked: keepsSecret,
        };
        setGroups((currentGroups) => currentGroups.map((group) => {
          if (group.id !== draft.groupId) return group;
          return {
            ...group,
            variables: draft.mode === 'add'
              ? [...group.variables, entry]
              : group.variables.map((item, index) => (index === draft.index ? entry : item)),
          };
        }));
        setDirty(true);
        setNotice(null);
        setRowErrors({});
        setConfirmDiscard(false);
        closeDraft();
      };

      /** Open the delete confirmation dialog for one variable. */
      const askRemove = (index) => {
        setNotice(null);
        setConfirmRemove({ groupId: activeGroupId, index });
      };

      /** Delete the confirmed variable from the local list (pending Save). */
      const confirmRemoveAt = (target) => {
        setGroups((currentGroups) => currentGroups.map((group) => (group.id === target.groupId
          ? { ...group, variables: group.variables.filter((_, position) => position !== target.index) }
          : group)));
        setDirty(true);
        setNotice(null);
        setRowErrors({});
        setConfirmRemove(null);
        setConfirmDiscard(false);
        focus(addRef);
      };

      const toggleRow = (index) => {
        setGroups((currentGroups) => currentGroups.map((group) => (group.id === activeGroupId
          ? {
            ...group,
            variables: group.variables.map((item, position) => (
              position === index ? { ...item, enabled: !item.enabled } : item)),
          }
          : group)));
        setDirty(true);
        setNotice(null);
        setConfirmRemove(null);
        setConfirmDiscard(false);
      };

      /** Toggle a whole group. Variable switches stay untouched. */
      const toggleGroup = (groupId) => {
        setGroups((currentGroups) => currentGroups.map((group) => (group.id === groupId
          ? { ...group, enabled: !group.enabled }
          : group)));
        setDirty(true);
        setNotice(null);
        setConfirmRemove(null);
        setConfirmDiscard(false);
      };

      /** Ask before removing a workspace group and all of its variables. */
      const askDeleteGroup = (groupId) => {
        setNotice(null);
        setConfirmRemove(null);
        setDeleteGroupTarget(groupId);
      };

      /** Remove the confirmed workspace group from the local draft (pending Save). */
      const confirmDeleteGroupNow = () => {
        if (deleteGroupTarget === null) return;
        const target = groups.find((group) => group.id === deleteGroupTarget);
        if (target === undefined || target.kind === 'global') {
          setDeleteGroupTarget(null);
          return;
        }
        setGroups((currentGroups) => currentGroups.filter((group) => group.id !== deleteGroupTarget));
        setSelectedGroupId('global');
        setSearch('');
        setPage(1);
        setRowErrors({});
        setDirty(true);
        setNotice(null);
        setConfirmRemove(null);
        setConfirmDiscard(false);
        setDeleteGroupTarget(null);
        focus(addRef);
      };

      const save = async () => {
        setSaving(true);
        setNotice(null);
        setRowErrors({});
        setConfirmRemove(null);
        setConfirmDiscard(false);
        const submitted = toWireGroups(groups);
        try {
          const response = await fetch(API, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ groups: submitted }),
          });
          const data = await response.json().catch(() => null);
          if (data?.ok === true) {
            applyServer(data);
            setDirty(false);
            setNotice({ kind: 'ok', text: t('saved') });
            focus(noticeRef);
          } else {
            const errors = Array.isArray(data?.errors) ? data.errors : [];
            const map = {};
            for (const item of errors) {
              if (typeof item?.index === 'number' && item.index >= 0) {
                const groupId = typeof item.groupId === 'string' && item.groupId !== ''
                  ? item.groupId
                  : activeGroupId;
                map[`${groupId}:${item.index}`] = issueText(t, item);
              }
            }
            setRowErrors(map);
            setNotice({
              kind: 'error',
              text: errors.length > 0
                ? issueText(t, errors[0])
                : data?.message ?? t('saveFailed', { status: response.status }),
            });
          }
        } catch {
          // The Host reloads this plugin while it writes its configuration, so a
          // transport failure can hide a save that did land: re-read and compare.
          try {
            const fresh = await fetch(API, { credentials: 'same-origin', cache: 'no-store' });
            const data = await fresh.json();
            if (sameGroups(toGroups(data?.groups, data?.variables), submitted)) {
              applyServer(data);
              setDirty(false);
              setNotice({ kind: 'ok', text: t('saved') });
              focus(noticeRef);
            } else {
              // Keep the user's list: the write did not land as submitted.
              setNotice({ kind: 'error', text: t('saveUnconfirmed') });
            }
          } catch {
            setNotice({ kind: 'error', text: t('saveFailed', { status: 'network' }) });
          }
        } finally {
          if (mounted.current) setSaving(false);
        }
      };

      const discard = () => {
        if (status === 'error') {
          load();
          return;
        }
        if (dirty) {
          setConfirmDiscard(true);
          return;
        }
        setDraft(null);
        setNotice(null);
        load();
      };

      const confirmDiscardNow = () => {
        setConfirmDiscard(false);
        setDraft(null);
        setNotice(null);
        load();
      };

      const selectGroup = (groupId) => {
        setSelectedGroupId(groupId);
        setSearch('');
        setPage(1);
        setRowErrors({});
        setNotice(null);
        setConfirmRemove(null);
      };

      const openNewGroup = () => {
        setNotice(null);
        setConfirmRemove(null);
        setGroupDialog({ workspaceId: ungroupedWorkspaces[0]?.id ?? '' });
      };

      const confirmNewGroup = () => {
        if (groupDialog === null) return;
        const workspace = workspaces.find((candidate) => candidate.id === groupDialog.workspaceId);
        if (workspace === undefined
          || groups.some((group) => group.kind === 'workspace' && group.workspaceId === workspace.id)
          || groups.length >= limits.maxGroups) return;
        const id = workspaceGroupId(workspace.id);
        setGroups((current) => [...current, {
          id,
          kind: 'workspace',
          workspaceId: workspace.id,
          name: workspace.title,
          enabled: true,
          available: true,
          variables: [],
        }]);
        setSelectedGroupId(id);
        setSearch('');
        setPage(1);
        setRowErrors({});
        setGroupDialog(null);
        setDirty(true);
        setNotice(null);
        setConfirmDiscard(false);
      };

      const readImportFile = async (file) => {
        if (file === null || file === undefined) return;
        try {
          if (typeof file.size === 'number' && file.size > limits.importMaxLength * 4) {
            setNotice({ kind: 'error', text: t('err.import_too_large', { max: limits.importMaxLength }) });
            return;
          }
          const text = await file.text();
          if (typeof text !== 'string') throw new Error('unreadable file');
          if (text.length > limits.importMaxLength) {
            setNotice({ kind: 'error', text: t('err.import_too_large', { max: limits.importMaxLength }) });
            return;
          }
          const name = typeof file.name === 'string' && file.name !== '' ? file.name : 'variables.json';
          setPendingImport({ name, text, loading: false, error: null });
        } catch {
          if (mounted.current) setNotice({ kind: 'error', text: t('importReadFailed') });
        }
      };

      const openImport = () => {
        setNotice(null);
        try { fileInputRef.current?.click?.(); } catch {
          if (mounted.current) setNotice({ kind: 'error', text: t('importReadFailed') });
        }
      };

      const onFileInput = (event) => {
        const file = event?.target?.files?.[0];
        try { if (event?.target) event.target.value = ''; } catch { /* resetting is optional */ }
        if (file !== undefined) readImportFile(file);
      };

      const confirmImport = async () => {
        if (pendingImport === null || pendingImport.loading === true) return;
        const content = pendingImport.text;
        setPendingImport({ ...pendingImport, loading: true, error: null });
        try {
          const response = await fetch(IMPORT_API, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ content }),
          });
          const data = await response.json().catch(() => null);
          if (data?.ok === true) {
            applyServer(data);
            setDirty(false);
            setConfirmRemove(null);
            setConfirmDiscard(false);
            setGroupDialog(null);
            setPendingImport(null);
            setNotice({ kind: 'ok', text: t('imported') });
            focus(noticeRef);
          } else {
            const errors = Array.isArray(data?.errors) ? data.errors : [];
            const message = errors.length > 0
              ? issueText(t, errors[0])
              : data?.message ?? t('importFailed');
            if (mounted.current) {
              setPendingImport((current) => (current === null ? null : { ...current, loading: false, error: message }));
            }
          }
        } catch {
          if (mounted.current) {
            setPendingImport((current) => (current === null
              ? null
              : { ...current, loading: false, error: t('importFailed') }));
          }
        }
      };

      const openExportDialog = () => {
        if (dirty) {
          setNotice({ kind: 'error', text: t('exportNeedsSave') });
          return;
        }
        setNotice(null);
        setExportDialog({
          filename: `dsh-variable-${exportTimestamp()}.json`,
          busy: false,
          error: null,
        });
      };

      const closeExportDialog = () => {
        if (exportDialog?.busy === true) return;
        setExportDialog(null);
      };

      const confirmExportDialog = async () => {
        if (exportDialog === null || exportDialog.busy === true) return;
        const filename = normalizeExportName(exportDialog.filename);
        if (filename === null) {
          setExportDialog({ ...exportDialog, error: t('exportFilenameInvalid') });
          return;
        }
        setExportDialog({ ...exportDialog, filename, busy: true, error: null });
        let fallback = false;
        try {
          const response = await fetch(EXPORT_API, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ filename }),
          });
          const data = await response.json().catch(() => null);
          if (data?.ok === true) {
            if (data.cancelled === true) {
              if (mounted.current) {
                setExportDialog((current) => (current === null
                  ? null
                  : { ...current, busy: false, error: null }));
              }
              return;
            }
            if (mounted.current) setExportDialog(null);
            const exportedPath = typeof data.path === 'string' ? data.path : filename;
            setNotice({ kind: 'ok', text: t('exported', { name: exportedPath }) });
            focus(noticeRef);
            return;
          }
          if (response.status === 503 && data?.code === 'PICKER_UNAVAILABLE') {
            fallback = true;
          } else {
            const message = typeof data?.message === 'string' ? data.message : t('exportFailed');
            if (mounted.current) {
              setExportDialog((current) => (current === null
                ? null
                : { ...current, busy: false, error: message }));
            }
            return;
          }
        } catch {
          if (mounted.current) {
            setExportDialog((current) => (current === null
              ? null
              : { ...current, busy: false, error: t('exportFailed') }));
          }
          return;
        }
        if (!fallback) return;
        // Remote/browser hosts without a native chooser keep a safe download
        // fallback; the desktop Host uses the directory chooser above.
        try {
          const response = await fetch(EXPORT_API, { credentials: 'same-origin', cache: 'no-store' });
          if (!response.ok) throw new Error('export failed');
          const text = await response.text();
          downloadTextFile(text, filename);
          if (mounted.current) setExportDialog(null);
          setNotice({ kind: 'ok', text: t('downloaded', { name: filename }) });
          focus(noticeRef);
        } catch {
          if (mounted.current) {
            setExportDialog((current) => (current === null
              ? null
              : { ...current, busy: false, error: t('exportFailed') }));
          }
        }
      };

      const locked = saving || exporting || draft !== null || confirmRemove !== null
        || confirmDiscard || deleteGroupTarget !== null || groupDialog !== null || pendingImport !== null
        || exportDialog !== null || status !== 'ready';

      const rowView = (item, index) => {
        return h('li', {
          key: `${item.name}:${index}`,
          className: 'dshv-row',
          'data-testid': `row-${index}`,
          'data-enabled': item.enabled ? 'true' : 'false',
        },
        h('div', { className: 'dshv-cell dshv-cell-name' },
          h('span', { className: 'dshv-name', title: item.name }, item.name),
          h('span', { className: 'dshv-type' }, t(`type.${item.type}`))),
        h('div', { className: 'dshv-cell dshv-cell-actions' },
          h('button', {
            type: 'button', className: 'dshv-switch', role: 'switch',
            'aria-checked': item.enabled ? 'true' : 'false',
            'aria-label': t('enabledFor', { name: item.name }),
            title: t('enabled'),
            'data-testid': `toggle-${index}`,
            disabled: locked,
            onClick: () => toggleRow(index),
          }, h('span', { className: 'dshv-switch-thumb' })),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': `edit-${index}`,
            'aria-label': t('editFor', { name: item.name }),
            disabled: locked,
            onClick: () => openEdit(index),
          }, t('edit')),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-variant': 'danger',
            'data-testid': confirmRemove !== null && confirmRemove.groupId === activeGroupId
              && confirmRemove.index === index ? `confirm-remove-${index}` : `remove-${index}`,
            'aria-label': t('removeFor', { name: item.name }),
            disabled: locked,
            onClick: () => askRemove(index),
          }, t('remove'))),
        h('div', { className: 'dshv-cell dshv-cell-desc' },
          h('span', {
            className: item.description === '' ? 'dshv-desc dshv-desc-empty' : 'dshv-desc',
            'data-testid': `desc-${index}`,
            title: item.description === '' ? undefined : item.description,
          }, item.description === '' ? '—' : item.description)),
        rowErrors[`${activeGroupId}:${index}`] === undefined
          ? null
          : h('div', {
            className: 'dshv-error dshv-row-error', role: 'alert', 'data-testid': `row-error-${index}`,
          }, rowErrors[`${activeGroupId}:${index}`]));
      };

      const FORM_FIELDS = ['name', 'type', 'value', 'description'];
      const FORM_LABELS = { name: 'dialogName', type: 'typeLabel', value: 'dialogValue', description: 'dialogDesc' };

      const draftView = () => {
        if (draft === null) return null;
        const update = (key, patch) => setDraft({ ...draft, ...patch, errors: { ...draft.errors, [key]: undefined } });
        const isSecret = draft.type === 'secret';
        const keepsSecret = isSecret && draft.keepValue;
        const editing = draft.mode === 'edit';
        // A stored secret the user has not chosen to show always reads as the
        // same ten dots, whatever its real length. "显示" swaps in the real value.
        const maskedStored = isSecret && !draft.reveal && editing && draft.value !== '';
        const invalid = (key) => (draft.errors[key] === undefined ? undefined : 'true');
        const describedBy = (key) => (draft.errors[key] === undefined ? undefined : `dshv-${key}-error`);
        const valueControl = draft.type === 'boolean'
          ? h('select', {
            className: 'dshv-select', 'data-testid': 'field-value', value: draft.value,
            'aria-label': t('valueLabel'),
            'aria-invalid': invalid('value'),
            'aria-describedby': describedBy('value'),
            onChange: (event) => update('value', { value: event.target.value }),
          },
          h('option', { value: '' }, t('boolChoose')),
          h('option', { value: 'true' }, 'true'),
          h('option', { value: 'false' }, 'false'))
          : h('input', {
            className: 'dshv-input',
            'data-testid': 'field-value',
            type: isSecret && !draft.reveal && !maskedStored ? 'password' : 'text',
            value: maskedStored ? t('secretMasked') : draft.value,
            readOnly: maskedStored,
            placeholder: keepsSecret ? t(draft.secretLoading ? 'secretLoading' : 'secretKeep') : t('valuePlaceholder'),
            autoComplete: 'off',
            spellCheck: false,
            'aria-label': t('valueLabel'),
            'aria-invalid': invalid('value'),
            'aria-describedby': describedBy('value'),
            onChange: (event) => {
              if (maskedStored) return;
              update('value', {
                value: event.target.value,
                keepValue: event.target.value === '' ? draft.keepValue : false,
              });
            },
          });
        const errorKeys = FORM_FIELDS.filter((key) => draft.errors[key] !== undefined);
        // Name and type are fixed once the variable exists: only a new variable
        // can choose them; editing changes the value and the description.
        const nameControl = editing
          ? h('span', { className: 'dshv-readonly', 'data-testid': 'field-name-static', title: draft.name }, draft.name)
          : h('input', {
            className: 'dshv-input', 'data-testid': 'field-name', value: draft.name,
            ref: nameRef,
            placeholder: t('namePlaceholder'), autoComplete: 'off', spellCheck: false,
            'aria-label': t('nameLabel'),
            'aria-invalid': invalid('name'),
            'aria-describedby': describedBy('name'),
            onChange: (event) => update('name', { name: event.target.value }),
          });
        const typeControl = editing
          ? h('span', { className: 'dshv-readonly', 'data-testid': 'field-type-static' }, t(`type.${draft.type}`))
          : h('select', {
            className: 'dshv-select', 'data-testid': 'field-type', value: draft.type,
            'aria-label': t('typeLabel'),
            'aria-invalid': invalid('type'),
            'aria-describedby': describedBy('type'),
            onChange: (event) => {
              const type = event.target.value;
              update('type', {
                type,
                // A boolean keeps a value it can use and drops one it cannot.
                value: type === 'boolean' && draft.value !== 'true' && draft.value !== 'false' ? '' : draft.value,
                keepValue: type === 'secret' ? draft.keepValue : false,
                reveal: type === 'secret' ? draft.reveal : false,
              });
            },
          }, TYPES.map((type) => h('option', { key: type, value: type }, t(`type.${type}`))));

        return h('section', { className: 'dshv-dialog-form', 'data-testid': 'form' },
          h('div', {
            className: 'dshv-mask', role: 'presentation', 'data-testid': 'dialog-mask',
            onMouseDown: (event) => { if (event.target === event.currentTarget) closeDraft(); },
          },
          h('div', {
            className: 'dshv-dialog', role: 'dialog', 'aria-modal': 'true',
            'aria-label': t(draft.mode === 'add' ? 'createTitle' : 'editTitle'),
            ref: dialogRef,
          },
          h('div', { className: 'dshv-dialog-head' },
            h('h3', { className: 'dshv-title' }, t(draft.mode === 'add' ? 'createTitle' : 'editTitle')),
            h('button', {
              type: 'button', className: 'dshv-btn dshv-dialog-close', 'data-testid': 'cancel',
              'aria-label': t('closeDialog'), onClick: closeDraft,
            }, '×')),
          h('p', { className: 'dshv-hint', 'data-testid': 'form-hint' }, t('formHint')),
          h('div', { className: 'dshv-form-grid' },
            h('span', { className: 'dshv-form-label', 'data-testid': 'label-name' }, t('dialogName')),
            h('div', { className: 'dshv-form-row', 'data-testid': 'row-name' },
              h('div', { className: 'dshv-cell dshv-form-name' }, nameControl),
              h('div', { className: 'dshv-cell dshv-form-type', 'data-testid': 'cell-type' }, typeControl)),
            h('span', { className: 'dshv-form-label', 'data-testid': 'label-value' }, t('dialogValue')),
            h('div', { className: 'dshv-form-row', 'data-testid': 'row-value' },
              valueControl,
              isSecret && !(keepsSecret && draft.value === '')
                ? h('button', {
                  type: 'button', className: 'dshv-btn dshv-btn-compact dshv-form-reveal', 'data-testid': 'reveal',
                  'aria-pressed': draft.reveal ? 'true' : 'false',
                  onClick: () => setDraft({ ...draft, reveal: !draft.reveal }),
                }, t(draft.reveal ? 'hide' : 'reveal'))
                : null,
              draft.secretError
                ? h('span', { className: 'dshv-error', role: 'alert', 'data-testid': 'secret-error' }, draft.secretError)
                : null),
            h('span', { className: 'dshv-form-label', 'data-testid': 'label-desc' }, t('dialogDesc')),
            h('div', { className: 'dshv-form-row', 'data-testid': 'row-desc' },
              h('input', {
                className: 'dshv-input', 'data-testid': 'field-description',
                value: draft.description, placeholder: t('descPlaceholder'),
                'aria-label': t('descLabel'),
                'aria-invalid': invalid('description'),
                'aria-describedby': describedBy('description'),
                onChange: (event) => update('description', { description: event.target.value }),
              })),
            h('span', { className: 'dshv-form-label', 'data-testid': 'label-actions' }, ''),
            h('div', { className: 'dshv-form-row', 'data-testid': 'row-actions' },
              h('button', {
                type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-variant': 'primary',
                'data-testid': 'commit', onClick: commitDraft,
              }, t('save')))),
          errorKeys.length === 0
            ? null
            : h('div', { className: 'dshv-form-errors' },
              errorKeys.map((key) => h('div', {
                key, className: 'dshv-error', role: 'alert', id: `dshv-${key}-error`, 'data-testid': `error-${key}`,
              }, `${t(FORM_LABELS[key])}：${draft.errors[key]}`))))));
      };

      const confirmView = () => {
        if (confirmRemove === null) return null;
        const targetGroup = groups.find((group) => group.id === confirmRemove.groupId);
        const target = targetGroup?.variables[confirmRemove.index];
        if (target === undefined) return null;
        return h('div', {
          className: 'dshv-mask', role: 'presentation', 'data-testid': 'confirm-mask',
          onMouseDown: (event) => { if (event.target === event.currentTarget) setConfirmRemove(null); },
        },
        h('div', {
          className: 'dshv-dialog', role: 'dialog', 'aria-modal': 'true',
          'aria-label': t('removeTitle'), 'data-testid': 'confirm-dialog',
        },
        h('h3', { className: 'dshv-title' }, t('removeTitle')),
        h('p', { className: 'dshv-hint', 'data-testid': 'confirm-message' }, t('removeQuestion', { name: target.name })),
        h('div', { className: 'dshv-dialog-actions' },
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'cancel-remove',
            ref: confirmCancelRef, onClick: () => setConfirmRemove(null),
          }, t('removeCancel')),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-variant': 'danger',
            'data-testid': `confirm-remove-${confirmRemove.index}`, onClick: () => confirmRemoveAt(confirmRemove),
        }, t('confirmRemove')))));
      };

      const discardView = () => {
        if (!confirmDiscard) return null;
        const changes = describeChanges(baselineGroups, groups, t);
        const shown = changes.slice(0, 5);
        const remaining = changes.length - shown.length;
        return h('div', {
          className: 'dshv-mask', role: 'presentation', 'data-testid': 'discard-mask',
          onMouseDown: (event) => { if (event.target === event.currentTarget) setConfirmDiscard(false); },
        },
        h('div', {
          className: 'dshv-dialog', role: 'dialog', 'aria-modal': 'true',
          'aria-label': t('discardTitle'), 'data-testid': 'discard-dialog',
        },
        h('h3', { className: 'dshv-title' }, t('discardTitle')),
        h('p', { className: 'dshv-hint', 'data-testid': 'discard-question' }, t('discardQuestion')),
        shown.length === 0
          ? null
          : h('ul', { className: 'dshv-change-list', 'data-testid': 'discard-changes' },
            shown.map((line, index) => h('li', { key: index, 'data-testid': 'discard-change' }, line))),
        remaining > 0
          ? h('div', { className: 'dshv-change-more', 'data-testid': 'discard-more' }, t('discardMore', { count: remaining }))
          : null,
        h('div', { className: 'dshv-dialog-actions' },
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'cancel-discard',
            ref: discardCancelRef, onClick: () => setConfirmDiscard(false),
          }, t('removeCancel')),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-variant': 'danger',
            'data-testid': 'confirm-discard', onClick: confirmDiscardNow,
          }, t('confirmDiscard')))));
      };

      const groupDialogView = () => {
        if (groupDialog === null) return null;
        const atLimit = groups.length >= limits.maxGroups;
        const alreadyGrouped = groups.some((group) => group.kind === 'workspace'
          && group.workspaceId === groupDialog.workspaceId);
        const selected = workspaces.find((workspace) => workspace.id === groupDialog.workspaceId);
        const canCreate = !atLimit && !alreadyGrouped && selected !== undefined;
        return h('div', {
          className: 'dshv-mask', role: 'presentation', 'data-testid': 'group-mask',
          onMouseDown: (event) => { if (event.target === event.currentTarget) setGroupDialog(null); },
        },
        h('div', {
          className: 'dshv-dialog', role: 'dialog', 'aria-modal': 'true',
          'aria-label': t('newGroupTitle'), 'data-testid': 'group-dialog',
        },
        h('div', { className: 'dshv-dialog-head' },
          h('h3', { className: 'dshv-title' }, t('newGroupTitle')),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-dialog-close', 'data-testid': 'group-dialog-close',
            'aria-label': t('closeDialog'), onClick: () => setGroupDialog(null),
          }, '×')),
        h('p', { className: 'dshv-hint' }, t('newGroupHint')),
        atLimit
          ? h('div', { className: 'dshv-banner', 'data-kind': 'warn', 'data-testid': 'group-limit' },
            t('groupLimitReached', { max: limits.maxGroups }))
          : ungroupedWorkspaces.length === 0
            ? h('div', { className: 'dshv-empty', 'data-testid': 'group-empty' }, t('noWorkspaces'))
            : h('div', { className: 'dshv-form-grid' },
              h('span', { className: 'dshv-form-label' }, t('groupWorkspaceLabel')),
              h('div', { className: 'dshv-form-row' },
                h('select', {
                  className: 'dshv-select', 'data-testid': 'group-workspace-select',
                  value: groupDialog.workspaceId, 'aria-label': t('groupWorkspaceLabel'),
                  onChange: (event) => setGroupDialog({ workspaceId: event.target.value }),
                }, ungroupedWorkspaces.map((workspace) => h('option', { key: workspace.id, value: workspace.id },
                  workspace.title.trim() === '' ? t('unnamedWorkspace') : workspace.title))))),
        h('div', { className: 'dshv-dialog-actions' },
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'cancel-group',
            ref: groupCancelRef, onClick: () => setGroupDialog(null),
          }, t('cancel')),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-variant': 'primary',
            'data-testid': 'confirm-group', disabled: !canCreate, onClick: confirmNewGroup,
          }, t('createGroup')))));
      };

      const groupDeleteView = () => {
        if (deleteGroupTarget === null) return null;
        const target = groups.find((group) => group.id === deleteGroupTarget);
        if (target === undefined || target.kind === 'global') return null;
        const name = groupDisplayName(t, target);
        return h('div', {
          className: 'dshv-mask', role: 'presentation', 'data-testid': 'delete-group-mask',
          onMouseDown: (event) => { if (event.target === event.currentTarget) setDeleteGroupTarget(null); },
        },
        h('div', {
          className: 'dshv-dialog', role: 'dialog', 'aria-modal': 'true',
          'aria-label': t('deleteGroupTitle'), 'data-testid': 'delete-group-dialog',
        },
        h('div', { className: 'dshv-dialog-head' },
          h('h3', { className: 'dshv-title' }, t('deleteGroupTitle')),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-dialog-close', 'data-testid': 'delete-group-close',
            'aria-label': t('closeDialog'), onClick: () => setDeleteGroupTarget(null),
          }, '×')),
        h('p', { className: 'dshv-hint', 'data-testid': 'delete-group-question' },
          t('deleteGroupQuestion', { name, count: target.variables.length })),
        h('p', { className: 'dshv-hint' }, t('deleteGroupHint')),
        h('div', { className: 'dshv-dialog-actions' },
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'cancel-delete-group',
            ref: deleteGroupCancelRef, onClick: () => setDeleteGroupTarget(null),
          }, t('cancel')),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-variant': 'danger',
            'data-testid': 'confirm-delete-group', onClick: confirmDeleteGroupNow,
          }, t('confirmDeleteGroup')))));
      };

      const importConfirmView = () => {
        if (pendingImport === null) return null;
        const loading = pendingImport.loading === true;
        return h('div', {
          className: 'dshv-mask', role: 'presentation', 'data-testid': 'import-confirm-mask',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget && !loading) setPendingImport(null);
          },
        },
        h('div', {
          className: 'dshv-dialog', role: 'dialog', 'aria-modal': 'true',
          'aria-label': t('importConfirmTitle'), 'data-testid': 'import-confirm',
        },
        h('div', { className: 'dshv-dialog-head' },
          h('h3', { className: 'dshv-title' }, t('importConfirmTitle')),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-dialog-close', 'data-testid': 'import-close',
            'aria-label': t('closeDialog'), disabled: loading,
            onClick: () => { if (!loading) setPendingImport(null); },
          }, '×')),
        h('p', { className: 'dshv-hint', 'data-testid': 'import-confirm-text' },
          t('importConfirmText', { name: pendingImport.name })),
        h('p', { className: 'dshv-hint' }, t('importConfirmReplace')),
        h('p', { className: 'dshv-hint' }, t('importConfirmUnsaved')),
        pendingImport.error === null || pendingImport.error === undefined
          ? null
          : h('div', {
            className: 'dshv-banner', 'data-kind': 'error', role: 'alert', 'data-testid': 'import-error',
          }, pendingImport.error),
        h('div', { className: 'dshv-dialog-actions' },
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'cancel-import',
            ref: importCancelRef, disabled: loading, onClick: () => setPendingImport(null),
          }, t('cancel')),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-variant': 'danger',
            'data-testid': 'confirm-import', disabled: loading, onClick: confirmImport,
          }, loading ? t('importing') : t('confirmImport')))));
      };

      const exportDialogView = () => {
        if (exportDialog === null) return null;
        const busy = exportDialog.busy === true;
        return h('div', {
          className: 'dshv-mask', role: 'presentation', 'data-testid': 'export-mask',
          onMouseDown: (event) => {
            if (event.target === event.currentTarget && !busy) closeExportDialog();
          },
        },
        h('div', {
          className: 'dshv-dialog', role: 'dialog', 'aria-modal': 'true',
          'aria-label': t('exportTitle'), 'data-testid': 'export-dialog',
        },
        h('div', { className: 'dshv-dialog-head' },
          h('h3', { className: 'dshv-title' }, t('exportTitle')),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-dialog-close', 'data-testid': 'export-close',
            'aria-label': t('closeDialog'), disabled: busy, onClick: closeExportDialog,
          }, '×')),
        h('p', { className: 'dshv-hint' }, t('exportDialogHint')),
        h('div', { className: 'dshv-form-grid' },
          h('span', { className: 'dshv-form-label' }, t('exportFilenameLabel')),
          h('div', { className: 'dshv-form-row' },
            h('input', {
              className: 'dshv-input', 'data-testid': 'export-filename', ref: exportNameRef,
              value: exportDialog.filename, disabled: busy, autoComplete: 'off', spellCheck: false,
              'aria-label': t('exportFilenameLabel'),
              'aria-invalid': exportDialog.error ? 'true' : undefined,
              onChange: (event) => setExportDialog({ ...exportDialog, filename: event.target.value, error: null }),
            }))),
        exportDialog.error
          ? h('div', {
            className: 'dshv-banner', 'data-kind': 'error', role: 'alert', 'data-testid': 'export-error',
          }, exportDialog.error)
          : null,
        h('div', { className: 'dshv-dialog-actions' },
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'cancel-export',
            ref: exportCancelRef, disabled: busy, onClick: closeExportDialog,
          }, t('cancel')),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-variant': 'primary',
            'data-testid': 'confirm-export', disabled: busy, onClick: confirmExportDialog,
          }, busy ? t('exporting') : t('chooseExportDirectory')))));
      };

      const banners = [];
      if (loadFailure !== null) {
        banners.push(h('div', {
          key: 'load-failure', className: 'dshv-banner', 'data-kind': 'error', role: 'alert',
          'data-testid': 'load-failure',
        }, loadFailure));
      }
      if (loadError !== null) {
        banners.push(h('div', {
          key: 'load-error', className: 'dshv-banner', 'data-kind': 'warn', role: 'alert',
          'data-testid': 'load-error',
        }, `${t('loadErrorTitle')} ${issueText(t, loadError)}`));
      }
      if (issues.length > 0) {
        banners.push(h('div', {
          key: 'issues', className: 'dshv-banner', 'data-kind': 'warn', 'data-testid': 'issues',
        },
        t('issuesTitle'),
        h('ul', { className: 'dshv-issues' },
          issues.map((item, index) => h('li', { key: index },
            `${item?.name === '' || item?.name === undefined ? `#${(item?.index ?? 0) + 1}` : item.name}: ${issueText(t, item)}`)))));
      }
      if (notice !== null) {
        banners.push(h('div', {
          key: 'notice', className: 'dshv-banner', 'data-kind': notice.kind,
          role: notice.kind === 'error' ? 'alert' : 'status',
          tabIndex: -1, ref: noticeRef, 'data-testid': 'notice',
        }, notice.text));
      }

      let listNode = null;
      let pagerNode = null;
      if (status === 'loading') {
        listNode = h('div', { className: 'dshv-empty', role: 'status', 'data-testid': 'loading' }, t('loading'));
      } else if (status !== 'error') {
        if (list.length === 0) {
          listNode = h('div', { className: 'dshv-empty', 'data-testid': 'empty' }, t('empty'));
        } else {
              const indexed = list.map((item, index) => ({ item, index }))
                .filter(({ item }) => matchesSearch(item, search));
              const pages = Math.max(1, Math.ceil(indexed.length / PAGE_SIZE));
              const currentPage = Math.min(page, pages);
              const start = (currentPage - 1) * PAGE_SIZE;
              const visible = indexed.slice(start, start + PAGE_SIZE);
              listNode = visible.length === 0
                ? h('div', { className: 'dshv-empty', 'data-testid': 'search-empty' }, t('searchEmpty'))
                : h('ul', { className: 'dshv-list', 'data-testid': 'list' },
                  visible.map(({ item, index }) => rowView(item, index)));
              // The pager sits below the scrolling list, so it stays visible while the list scrolls.
              pagerNode = pages > 1 || search !== ''
                ? h('div', { className: 'dshv-pager', 'data-testid': 'pager' },
                  h('button', {
                    type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'prev-page',
                    disabled: currentPage <= 1, onClick: () => setPage(currentPage - 1),
                  }, t('prevPage')),
                  h('span', { className: 'dshv-page-info', 'data-testid': 'page-info' },
                    t('pageInfo', { page: currentPage, pages, count: indexed.length })),
                  h('button', {
                    type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'next-page',
                    disabled: currentPage >= pages, onClick: () => setPage(currentPage + 1),
                  }, t('nextPage')))
                : null;
        }
      }
      const body = h('div', { className: 'dshv-list-scroll', 'data-testid': 'list-scroll' }, listNode);

      const resetLabel = status === 'error' ? t('retry') : t('discard');
      const activeGroupName = activeGroup === undefined ? '' : groupDisplayName(t, activeGroup);
      const groupBarNode = status === 'ready' && activeGroup !== undefined
        ? h('div', { className: 'dshv-group-bar', 'data-testid': 'group-bar' },
          h('span', { className: 'dshv-group-label' }, t('groupSelectLabel')),
          h('select', {
            className: 'dshv-select dshv-group-select', 'data-testid': 'group-select',
            value: activeGroupId, 'aria-label': t('groupSelectLabel'), disabled: locked,
            onChange: (event) => selectGroup(event.target.value),
          }, groups.map((group) => {
            const name = groupDisplayName(t, group);
            const suffix = group.kind === 'workspace' && !group.available ? t('groupUnavailableSuffix') : '';
            return h('option', { key: group.id, value: group.id }, `${name}${suffix}`);
          })),
          h('button', {
            type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'new-group',
            disabled: locked || groups.length >= limits.maxGroups, onClick: openNewGroup,
          }, t('newWorkspaceGroup')))
        : null;
      const groupPanelNode = status === 'ready' && activeGroup !== undefined
        ? h('div', {
          className: 'dshv-group-panel', 'data-testid': 'group-panel',
          'data-group-id': activeGroup.id, 'data-enabled': activeGroup.enabled ? 'true' : 'false',
        },
        h('div', { className: 'dshv-group-main' },
          h('div', { className: 'dshv-group-title-row' },
            h('span', { className: 'dshv-group-title', 'data-testid': 'group-name' }, activeGroupName),
            activeGroup.kind === 'workspace'
              ? h('span', { className: 'dshv-group-tag' }, t('workspaceGroup'))
              : null),
          activeGroup.available === false
            ? h('div', {
              className: 'dshv-group-note', 'data-kind': 'warn', 'data-testid': 'group-missing-note',
            }, t('groupMissingNote'))
            : null,
          activeGroup.enabled
            ? null
            : h('div', {
              className: 'dshv-group-note', 'data-kind': 'warn', 'data-testid': 'group-disabled-note',
            }, t('groupDisabledNote'))),
        h('div', { className: 'dshv-group-actions' },
          h('div', { className: 'dshv-group-switch-wrap' },
            h('span', null, t('groupEnabled')),
            h('button', {
              type: 'button', className: 'dshv-switch', role: 'switch',
              'aria-checked': activeGroup.enabled ? 'true' : 'false',
              'aria-label': t('groupEnabledFor', { name: activeGroupName }),
              title: t('groupEnabled'), 'data-testid': 'group-toggle',
              disabled: locked, onClick: () => toggleGroup(activeGroup.id),
            }, h('span', { className: 'dshv-switch-thumb' }))),
          activeGroup.kind === 'workspace'
            ? h('button', {
              type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-variant': 'danger',
              'data-testid': 'delete-group', disabled: locked, onClick: () => askDeleteGroup(activeGroup.id),
            }, t('deleteGroup'))
            : null))
        : null;

      return h('div', { className: 'dshv-root', 'data-testid': 'root' },
        h('style', null, CSS),
        h('div', { className: 'dshv-heading' },
          h('h2', { className: 'dshv-title' }, t('title')),
          h('div', { className: 'dshv-heading-actions' },
            h('button', {
              type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'import',
              disabled: locked, onClick: openImport,
            }, t('import')),
            h('button', {
              type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'export',
              disabled: locked || dirty, title: dirty ? t('exportNeedsSave') : undefined,
              onClick: openExportDialog,
            }, t('export')))),
        h('p', { className: 'dshv-hint' }, t('hint')),
        h('p', { className: 'dshv-hint', 'data-testid': 'mode-note' }, t('modeNote')),
        banners,
        groupBarNode,
        groupPanelNode,
        status === 'ready' && list.length > 0
          ? h('div', { className: 'dshv-search-bar' },
            h('input', {
              className: 'dshv-input dshv-search', type: 'search', 'data-testid': 'search',
              value: search, placeholder: t('searchPlaceholder'),
              'aria-label': t('searchLabel'),
              onChange: (event) => {
                setSearch(event.target.value);
                setPage(1);
              },
            }),
            search === ''
              ? null
              : h('button', {
                type: 'button', className: 'dshv-btn dshv-btn-compact', 'data-testid': 'search-clear',
                'aria-label': t('searchClear'), onClick: () => { setSearch(''); setPage(1); },
              }, '×'))
          : null,
        h('div', { className: 'dshv-toolbar' },
          h('button', {
            type: 'button', className: 'dshv-btn', 'data-testid': 'add', ref: addRef, onClick: openAdd,
            disabled: locked,
          }, t('add')),
          h('button', {
            type: 'button', className: 'dshv-btn', 'data-variant': 'primary', 'data-testid': 'save',
            onClick: save, disabled: !dirty || saving || exporting || status !== 'ready'
              || draft !== null || pendingImport !== null,
          }, saving ? t('saving') : t('save')),
          h('button', {
            type: 'button', className: 'dshv-btn', 'data-testid': 'reset', onClick: discard,
            disabled: saving || exporting || pendingImport !== null || status === 'loading'
              || (status !== 'error' && !dirty),
          }, resetLabel),
          dirty ? h('span', { className: 'dshv-dirty', 'data-testid': 'unsaved' }, t('unsaved')) : null,
          status === 'ready'
            ? h('span', { className: 'dshv-count', 'data-testid': 'count' },
              t('count', { count: list.length, max: limits.maxVariables }))
            : null),
        draft !== null && dirty
          ? h('p', { className: 'dshv-hint', 'data-testid': 'save-blocked' }, t('saveBlocked'))
          : null,
        draftView(),
        confirmView(),
        discardView(),
        groupDialogView(),
        groupDeleteView(),
        importConfirmView(),
        exportDialogView(),
        body,
        pagerNode,
        h('input', {
          type: 'file', accept: '.json,application/json', ref: fileInputRef,
          'data-testid': 'import-file', style: { display: 'none' }, tabIndex: -1,
          onChange: onFileInput,
        }));
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NS, DICTIONARIES),
          'dsh-variable: locale',
        );
        const t = ctx.locale.bind(NS);
        // One stable component identity: the owner mounts a stable type and the
        // section owns its own hook slots.
        const Section = (props) => h(VariablesPage, { ...props, t });
        ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name: 'settings.section', id: NS, order: 60, label: () => t('nav'), locale: NS },
          Section,
        ));
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register(
          { name: 'settings.section.icon', id: NS },
          NavIcon,
        ));
      },
    };
  },
});
