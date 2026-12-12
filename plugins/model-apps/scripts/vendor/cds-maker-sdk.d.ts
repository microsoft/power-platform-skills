type ThemeColor = string;
declare const THEME_PALETTE_SLOTS: readonly [
    "darker70",
    "darker60",
    "darker50",
    "darker40",
    "darker30",
    "darker20",
    "darker10",
    "primary",
    "lighter10",
    "lighter20",
    "lighter30",
    "lighter40",
    "lighter50",
    "lighter60",
    "lighter70",
    "lighter80"
];
type ThemePaletteSlot = (typeof THEME_PALETTE_SLOTS)[number];
interface AppHeaderColors {
    background: ThemeColor;
    foreground?: ThemeColor;
    backgroundHover?: ThemeColor;
    foregroundHover?: ThemeColor;
    backgroundPressed?: ThemeColor;
    foregroundPressed?: ThemeColor;
    backgroundSelected?: ThemeColor;
    foregroundSelected?: ThemeColor;
    additionalAttributes?: Record<string, string>;
}
interface AppThemeLogo {
    webResourceName?: string;
    tooltip?: string;
}
interface AppTheme {
    basePaletteColor?: ThemeColor;
    lockPrimary?: boolean;
    vibrancy?: number;
    hueTorsion?: number;
    font?: string;
    palette?: Partial<Record<ThemePaletteSlot, ThemeColor>>;
    appHeader?: AppHeaderColors;
    logo?: AppThemeLogo;
    additionalAttributes?: Record<string, string>;
}
interface SetAppThemeOptions {
    publisherPrefix?: string;
    publish?: boolean;
}
type AppThemeSource = 'app' | 'environment' | 'none' | 'unknown';
interface AppThemeBinding {
    source: AppThemeSource;
    webResourceName?: string;
    theme?: AppTheme;
    exact?: boolean;
    diagnostics?: string[];
    sdkVersion?: boolean;
}
type AppThemeRowState = 'absent' | 'draft' | 'published' | 'publishedWithDraft' | 'removalPending';
type AppThemePendingReason = 'rowDraft' | 'removalPending' | 'resolvedDiffers';
interface AppThemeInfo {
    appId: string;
    appUniqueName: string;
    resolved: AppThemeBinding;
    row: {
        state: AppThemeRowState;
        publishedValue?: string;
        latestValue?: string;
    };
    afterPublish: AppThemeBinding;
    pendingPublish: boolean;
    pendingReasons: AppThemePendingReason[];
    headerColorOverride?: {
        source: 'app' | 'environment';
        webResourceName: string;
    };
    warnings: string[];
}
type AppThemeWriteOutcome = 'created' | 'updated' | 'removed' | 'unchanged';
interface SetAppThemeResult {
    appId: string;
    outcome: AppThemeWriteOutcome;
    webResource?: {
        id: string;
        name: string;
        created: boolean;
    };
    published: boolean;
    resolution?: 'verified' | 'lagging';
    resolved: {
        source: AppThemeSource;
        webResourceName?: string;
    };
    rowState: AppThemeRowState;
    pendingPublish: boolean;
    pendingReasons: AppThemePendingReason[];
    superseded: string[];
    solutionComponentsAdded: Array<'webResource' | 'appSetting' | 'app'>;
    warnings: string[];
}
interface RawNode {
    n: string;
    a: Array<[
        string,
        string
    ]>;
    c: RawNode[];
}
interface BagChild {
    i: number;
    node: RawNode;
}
interface WrapperInfo {
    n: string;
    a: Array<[
        string,
        string
    ]>;
    c: BagChild[];
}
interface HybridBag {
    a: Array<[
        string,
        string
    ]>;
    c: BagChild[];
    w?: WrapperInfo;
}
interface RowBag {
    a: Array<[
        string,
        unknown
    ]>;
}
interface FormArtifact {
    id: string;
    name: string;
    entityLogicalName: string;
    formType: 'Main' | 'QuickCreate' | 'QuickView' | 'Card';
    description?: string;
    status: 'Active' | 'Inactive';
    tabs: FormTab[];
    bag: HybridBag;
}
interface FormTab {
    id: string;
    name: string;
    label: string;
    expanded: boolean;
    visible: boolean;
    columns: FormColumn[];
    bag: HybridBag;
}
interface FormColumn {
    width?: string;
    sections: FormSection[];
    bag: HybridBag;
}
interface FormSection {
    id: string;
    name: string;
    label: string;
    visible: boolean;
    showLabel: boolean;
    columns: number;
    rows: FormRow[];
    bag: HybridBag;
}
interface FormRow {
    cells: FormCell[];
    bag: HybridBag;
}
interface FormCell {
    id: string;
    visible: boolean;
    colspan: number;
    rowspan: number;
    control: FormControl | null;
    bag: HybridBag;
}
interface FormControl {
    id: string;
    classId: string;
    fieldName: string | null;
    type: string;
    isRequired: boolean;
    isReadOnly: boolean;
    label: string;
    showLabel: boolean;
    parameters: Record<string, string>;
    genPage?: FormGenPageEmbed;
    customControl?: FormCustomControl;
    bag: HybridBag;
}
interface FormCustomControl {
    name: string;
    parameters?: Record<string, string | number | boolean>;
    formFactors?: Array<'web' | 'phone' | 'tablet'>;
}
interface FormGenPageEmbed {
    pageId: string;
    inputData?: Record<string, unknown>;
}
interface FormSecurityRolesOptions {
    everyone?: boolean;
    roleIds?: string[];
    fallbackForm?: boolean;
    order?: number;
}
interface ViewArtifact {
    id: string;
    name: string;
    description: string;
    entityLogicalName: string;
    queryType: number;
    isDefault: boolean;
    columns: ViewColumn[];
    filters: FilterGroup;
    sort: SortExpression[];
    linkEntities?: ViewLinkEntity[];
    findColumns?: string[];
    fetchBag?: HybridBag;
    layoutBag?: HybridBag;
}
interface ViewColumn {
    name: string;
    width: number;
    order: number;
    relatedEntity?: string;
    sourceAttribute?: string;
}
interface FilterGroup {
    type: 'and' | 'or';
    conditions: FilterCondition[];
    groups: FilterGroup[];
}
interface FilterCondition {
    attribute: string;
    operator: string;
    value?: string;
    entityname?: string;
}
interface SortExpression {
    attribute: string;
    descending: boolean;
    entityname?: string;
}
interface ViewLinkEntity {
    name: string;
    from: string;
    to: string;
    alias?: string;
    linkType?: 'inner' | 'outer';
    filters?: FilterGroup;
}
type BusinessRuleBag = Record<string, unknown>;
interface BusinessRuleFieldMetadata {
    logicalName: string;
    displayName: string;
    attributeType: string;
    isCustomAttribute: boolean;
    requiredLevel?: string;
    maxLength?: number;
    options?: Array<{
        value: number;
        label: string;
    }>;
    targets?: string[];
    minValue?: number;
    maxValue?: number;
}
type BusinessRuleScope = 'Entity' | 'AllForms' | (string & Record<never, never>);
type BusinessRuleStatus = 'Draft' | 'Active' | 'Inactive';
interface BusinessRuleArtifact {
    id: string | null;
    name: string;
    description: string;
    entityLogicalName: string;
    scope: BusinessRuleScope;
    status: BusinessRuleStatus;
    rootCondition: ConditionNode | null;
    bag?: BusinessRuleBag;
}
interface ConditionNode {
    id: string;
    displayName: string;
    logic: 'AND' | 'OR';
    clauses: Clause[];
    trueBranch: BranchItem[];
    falseBranch: BranchItem[];
    bag?: BusinessRuleBag;
}
interface BusinessRuleLookupValue {
    entityType: string;
    id: string;
    label?: string;
    workflowType?: string;
}
interface BusinessRuleExpressionOperand {
    kind: 'field' | 'value';
    field?: string;
    value?: string;
    workflowType?: string;
}
interface BusinessRuleExpressionModel {
    leftField: string;
    leftWorkflowType?: string;
    operator: '+' | '-' | '*' | '/';
    right: BusinessRuleExpressionOperand;
    dateArithmetic?: boolean;
}
type BusinessRuleClauseOperator = 'Equals' | 'DoesNotEqual' | 'Contains' | 'DoesNotContain' | 'BeginsWith' | 'DoesNotBeginWith' | 'EndsWith' | 'DoesNotEndWith' | 'IsGreaterThan' | 'IsGreaterThanEqualTo' | 'IsLessThan' | 'IsLessThanEqualTo' | 'On' | 'NotOn' | 'ContainsData' | 'DoesNotContainData';
type BusinessRuleValueType = 'Value' | 'Field' | 'Expression' | 'Lookup' | 'Clear' | 'Parameter';
interface Clause {
    id: string;
    field: string;
    fieldDisplayName?: string;
    operator: BusinessRuleClauseOperator;
    valueType: BusinessRuleValueType;
    value?: string;
    valueField?: string;
    lookupValue?: BusinessRuleLookupValue;
    expression?: BusinessRuleExpressionModel;
    rawExpression?: unknown;
    valueWorkflowType?: string;
    bag?: BusinessRuleBag;
}
type BranchItem = ConditionNode | ActionNode;
type BusinessRuleActionType = 'Recommendation' | 'LockUnlock' | 'ShowErrorMessage' | 'SetFieldValue' | 'SetDefaultValue' | 'SetBusinessRequired' | 'SetVisibility';
interface BusinessRuleActionBase {
    id: string;
    kind?: 'action';
    displayName: string;
    field: string;
    stepName?: string;
    stepLabels?: {
        list: unknown[];
    };
    bag?: BusinessRuleBag;
}
interface BusinessRuleValueBearingAction extends BusinessRuleActionBase {
    valueType: BusinessRuleValueType;
    valueWorkflowType?: string;
    value?: string;
    valueField?: string;
    lookupValue?: BusinessRuleLookupValue;
    expression?: BusinessRuleExpressionModel;
    rawExpression?: unknown;
}
interface RecommendationApplyAction {
    id: string;
    field: string;
    valueType: BusinessRuleValueType;
    valueWorkflowType?: string;
    value?: string;
    valueField?: string;
    lookupValue?: BusinessRuleLookupValue;
    expression?: BusinessRuleExpressionModel;
    rawExpression?: unknown;
    stepName?: string;
    displayName?: string;
    bag?: BusinessRuleBag;
}
interface RecommendationActionStepMeta {
    id?: string;
    name?: string;
    description?: string;
    stepLabels?: unknown;
    processId?: string;
    uniqueName?: string;
    actionType?: string;
}
interface RecommendationAction extends BusinessRuleActionBase {
    type: 'Recommendation';
    recommendationTitle: string;
    messageText: string;
    acceptanceText?: string;
    applyActions: RecommendationApplyAction[];
    recommendationActionStepMeta?: RecommendationActionStepMeta;
}
interface LockUnlockAction extends BusinessRuleActionBase {
    type: 'LockUnlock';
    lock: boolean;
}
interface ShowErrorMessageAction extends BusinessRuleActionBase {
    type: 'ShowErrorMessage';
    errorMessage: string;
    messageLevel?: string;
    messageActionSteps?: {
        list: unknown[];
    };
}
interface SetFieldValueAction extends BusinessRuleValueBearingAction {
    type: 'SetFieldValue';
}
interface SetDefaultValueAction extends BusinessRuleValueBearingAction {
    type: 'SetDefaultValue';
}
interface SetBusinessRequiredAction extends BusinessRuleActionBase {
    type: 'SetBusinessRequired';
    required: boolean;
}
interface SetVisibilityAction extends BusinessRuleActionBase {
    type: 'SetVisibility';
    visible: boolean;
}
type ActionNode = RecommendationAction | LockUnlockAction | ShowErrorMessageAction | SetFieldValueAction | SetDefaultValueAction | SetBusinessRequiredAction | SetVisibilityAction;
interface AppArtifact {
    id: string;
    name: string;
    uniqueName: string;
    description: string;
    aiDescription?: string;
    siteMap: SiteMap;
    sitemapId?: string;
    iconWebResourceId?: string;
    headerAndNavigationRefresh?: boolean;
    published?: boolean;
    components?: AppComponents;
    bag?: HybridBag;
}
interface AppComponents {
    forms?: string[];
    views?: string[];
    charts?: string[];
    dashboards?: string[];
    mainFormsByTable?: Record<string, string[]>;
    mainFormsOnUpdate?: 'addOnly' | 'exact';
}
interface AppMainFormsOutcome {
    mode: 'create' | 'addOnly' | 'exact';
    tables: AppMainFormsTableOutcome[];
    published: 'matches' | 'differs' | 'unreadable' | 'notRead';
}
interface AppMainFormsTableOutcome {
    table: string;
    membership: 'exact' | 'notExact' | 'inconclusive';
    removed: string[];
    retained: string[];
    missing: string[];
    reason?: string;
}
interface SiteMap {
    areas: SiteMapArea[];
    bag?: HybridBag;
}
interface SiteMapArea {
    id: string;
    title: string;
    icon?: string;
    vectorIcon?: string;
    groups: SiteMapGroup[];
    bag?: HybridBag;
}
interface SiteMapGroup {
    id: string;
    title: string;
    subAreas: SiteMapSubArea[];
    bag?: HybridBag;
}
interface SiteMapSubArea {
    id: string;
    type: 'Entity' | 'URL' | 'DashBoard' | 'CustomPage' | 'GenPage';
    entity?: string;
    url?: string;
    dashboardId?: string;
    dashboardUrl?: string;
    page?: string;
    genPageId?: string;
    title: string;
    icon?: string;
    vectorIcon?: string;
    bag?: HybridBag;
}
interface CommandBag {
    a: Array<[
        string,
        unknown
    ]>;
}
interface CommandArtifact {
    id: string;
    entityLogicalName: string;
    commandBars: CommandBar[];
    bag?: CommandBag;
}
interface CommandBar {
    location: 'MainTab' | 'ContextualTab' | 'HomeTab';
    groups: CommandGroup[];
}
interface CommandGroup {
    id: string;
    title: string;
    controls: CommandControl[];
    bag?: CommandBag;
}
interface CommandJavaScriptAction {
    type: 'javascript';
    webResourceId: string;
    libraryName?: string;
    functionName: string;
    parameters?: string;
}
interface CommandFlyoutGroup {
    id: string;
    bag?: CommandBag;
    childIds: string[];
}
interface CommandControl {
    id: string;
    type: 'Button' | 'FlyoutAnchor' | 'SplitButton';
    label: string;
    icon?: string;
    command: string;
    action?: CommandJavaScriptAction;
    hidden?: boolean;
    disabled?: boolean;
    location?: number;
    children?: CommandControl[];
    flyoutGroupId?: string;
    flyoutGroupBag?: CommandBag;
    flyoutGroups?: CommandFlyoutGroup[];
    bag?: CommandBag;
}
interface ChartArtifact {
    id: string;
    name: string;
    description: string;
    entityLogicalName: string;
    chartType: ChartSeriesType;
    isDefault: boolean;
    series: ChartSeries[];
    categories: ChartCategory[];
    presentation: ChartPresentation;
    dataBag?: HybridBag;
    presentationBag?: HybridBag;
    rowBag?: HybridBag;
}
type ChartSeriesType = 'Column' | 'StackedColumn' | 'StackedColumn100' | 'Bar' | 'StackedBar' | 'StackedBar100' | 'Area' | 'StackedArea' | 'StackedArea100' | 'Line' | 'Pie' | 'Doughnut' | 'Funnel' | 'Tag';
interface ChartSeries {
    attribute: string;
    aggregate: string;
    seriesType?: ChartSeriesType;
    relatedEntity?: string;
    alias?: string;
}
interface ChartCategory {
    attribute: string;
    dateGrouping?: string;
    relatedEntity?: string;
    alias?: string;
}
interface ChartPresentation {
    palette?: string;
    showLegend: boolean;
    title?: string;
}
interface DashboardArtifact {
    id: string;
    name: string;
    description: string;
    dashboardType: 'Standard' | 'Interactive';
    entityLogicalName: string | null;
    enabledForMobile: boolean;
    layoutType: number;
    components: DashboardComponent[];
    bag: HybridBag;
}
interface DashboardRow {
    formid?: string;
    name?: string;
    description?: string;
    formxml?: string;
    type?: string | number;
    objecttypecode?: string;
    istabletenabled?: boolean;
}
interface DashboardComponent {
    id: string;
    type: string;
    name: string;
    classId: string;
    position: {
        tabIndex: number;
        columnIndex: number;
        sectionIndex: number;
        rowIndex: number;
        cellIndex: number;
    };
    colspan: number;
    rowspan: number;
    parameters: Record<string, string>;
    icProperties?: string;
    bag: HybridBag;
}
type GenPageFileContent = {
    status: 'available';
    data: string;
} | {
    status: 'unavailable';
    reason: 'missing' | 'unpublished';
};
interface GenPageFile {
    id: string;
    name: string;
    fileType: number;
    content: GenPageFileContent;
}
type GenPageJsonValue = string | number | boolean | null | GenPageJsonValue[] | {
    [key: string]: GenPageJsonValue;
};
interface GenPageConversationEntry {
    sender: 'user' | 'agent';
    message: string;
    createdOn: string;
}
interface GenPageTurn {
    prompt: string;
    agentMessage?: string;
    id?: string;
}
interface GenPageBag {
    rows?: {
        source?: string;
        output?: string;
        config?: string;
        prompt?: string;
    };
    output?: GenPageFileContent;
    config?: Record<string, GenPageJsonValue>;
    configKeys?: string[];
    prompt?: Record<string, GenPageJsonValue>;
    promptKeys?: string[];
}
interface GenPageArtifact {
    id: string;
    name: string;
    source?: string;
    dataSources?: string[];
    model?: string;
    firstPrompt?: string;
    firstAgentMessage?: string;
    newTurn?: GenPageTurn;
    connectorBindings?: GenPageJsonValue;
    actionBindings?: GenPageJsonValue;
    conversation?: GenPageConversationEntry[];
    files: GenPageFile[];
    bag?: GenPageBag;
}
interface GenPageTypeScript {
    readonly version: string;
    transpileModule(...args: never[]): unknown;
}
type GenPageTypeScriptProvider = GenPageTypeScript | (() => GenPageTypeScript | Promise<GenPageTypeScript>);
type GenPageIteration = 'legacy' | 'iterator';
type GenPageRuntimeTypesDetail = 'None' | 'ColorsDefaultsConstraints' | 'ColorsDefaultsConstraintsDescriptions';
interface GenPageRuntimeTypesOptions {
    detail?: GenPageRuntimeTypesDetail;
}
interface BpfArtifact {
    id: string | null;
    name: string;
    uniqueName?: string;
    entityLogicalName: string;
    description?: string;
    status: 'Draft' | 'Active';
    order?: number;
    stages: BpfStage[];
    globalActions?: BpfAction[];
    securityRoles?: BpfSecurityRoleGrant[];
    bag?: BpfBag;
}
type BpfBag = Record<string, unknown> & {
    xaml?: HybridBag;
    xamlProlog?: string;
    xamlEol?: 'crlf' | 'lf';
};
interface BpfStage {
    id: string;
    name: string;
    category?: number;
    entityLogicalName: string;
    relationshipName?: string;
    nextStageId?: string;
    steps: BpfStep[];
    actions?: BpfAction[];
    branch?: BpfBranch;
    bag?: BpfBag;
}
interface BpfStep {
    id: string;
    name: string;
    fieldName?: string;
    required?: boolean;
    bag?: BpfBag;
}
interface BpfAction {
    id: string;
    kind: 'workflow' | 'action' | 'flow';
    trigger: 'stageEntry' | 'stageExit' | 'processCompleted' | 'processAbandoned';
    processId: string;
    uniqueName?: string;
    bag?: BpfBag;
}
interface BpfBranch {
    logic: 'AND' | 'OR';
    clauses: BpfBranchClause[];
    nextStageId: string;
    bag?: BpfBag;
}
interface BpfBranchClause {
    fieldName: string;
    operator: string;
    value?: string;
}
interface BpfSecurityRoleGrant {
    roleId: string;
    access: Array<'create' | 'read' | 'write' | 'delete'>;
}
type EnvironmentVariableType = 'string' | 'number' | 'boolean' | 'json' | 'dataSource' | 'secret';
interface EnvironmentVariableValue {
    value: string | null;
    id?: string;
}
interface EnvironmentVariableArtifact {
    id: string;
    schemaName: string;
    name: string;
    description: string | null;
    type: EnvironmentVariableType;
    defaultValue: string | null;
    currentValue: EnvironmentVariableValue | null;
    isRequired: boolean;
    valueSchema?: string | null;
    connectorId?: string | null;
    parameterKey?: string | null;
    parentId?: string | null;
    bag?: RowBag;
}
interface ConnectionReferenceArtifact {
    id: string;
    logicalName: string;
    name: string;
    description: string | null;
    connectorId: string;
    connectionId: string | null;
    customConnectorId?: string | null;
    bag?: RowBag;
}
type FieldPermissionUnmaskedRead = 'none' | 'oneRecord' | 'allRecords';
interface FieldPermission {
    table: string;
    column: string;
    read: boolean;
    create: boolean;
    update: boolean;
    readUnmasked?: FieldPermissionUnmaskedRead;
    id?: string;
}
interface FieldSecurityProfileArtifact {
    id: string;
    name: string;
    description: string | null;
    permissions: FieldPermission[];
}
type CustomApiBinding = 'global' | 'entity' | 'entityCollection';
type CustomApiProcessingSteps = 'none' | 'asyncOnly' | 'syncAndAsync';
type CustomApiDataType = 'boolean' | 'dateTime' | 'decimal' | 'entity' | 'entityCollection' | 'entityReference' | 'float' | 'integer' | 'money' | 'picklist' | 'string' | 'stringArray' | 'guid';
interface CustomApiRequestParameter {
    id?: string;
    uniqueName: string;
    type: CustomApiDataType;
    isOptional?: boolean;
    entityLogicalName?: string | null;
    name?: string | null;
    displayName?: string | null;
    description?: string | null;
}
interface CustomApiResponseProperty {
    id?: string;
    uniqueName: string;
    type: CustomApiDataType;
    entityLogicalName?: string | null;
    name?: string | null;
    displayName?: string | null;
    description?: string | null;
}
interface CustomApiArtifact {
    id: string;
    uniqueName: string;
    name: string;
    displayName: string;
    description: string;
    binding: CustomApiBinding;
    boundEntityLogicalName: string | null;
    isFunction: boolean;
    isPrivate: boolean;
    allowedProcessingSteps: CustomApiProcessingSteps;
    enabledForWorkflow: boolean;
    executePrivilegeName: string | null;
    pluginTypeId: string | null;
    requestParameters: CustomApiRequestParameter[];
    responseProperties: CustomApiResponseProperty[];
}
type DuplicateRuleMatch = 'exact' | 'firstCharacters' | 'lastCharacters' | 'sameDate' | 'sameDateAndTime' | 'exactChoiceLabel' | 'exactChoiceValue';
interface DuplicateRuleCondition {
    id?: string;
    column: string;
    matchingColumn?: string;
    match: DuplicateRuleMatch;
    characters?: number | null;
    ignoreBlankValues?: boolean;
}
type DuplicateRuleStatus = 'published' | 'unpublished' | 'publishing';
interface DuplicateRuleArtifact {
    id: string;
    name: string;
    description?: string | null;
    entityLogicalName: string;
    matchingEntityLogicalName?: string;
    caseSensitive?: boolean;
    excludeInactiveRecords?: boolean;
    status: DuplicateRuleStatus;
    conditions: DuplicateRuleCondition[];
}
type TypedArtifact = FormArtifact | ViewArtifact | BusinessRuleArtifact | AppArtifact | CommandArtifact | ChartArtifact | DashboardArtifact | GenPageArtifact | BpfArtifact | EnvironmentVariableArtifact | ConnectionReferenceArtifact | FieldSecurityProfileArtifact | CustomApiArtifact | DuplicateRuleArtifact;
interface ArtifactByType {
    form: FormArtifact;
    view: ViewArtifact;
    businessRule: BusinessRuleArtifact;
    app: AppArtifact;
    command: CommandArtifact;
    chart: ChartArtifact;
    dashboard: DashboardArtifact;
    genPage: GenPageArtifact;
    bpf: BpfArtifact;
    environmentVariable: EnvironmentVariableArtifact;
    connectionReference: ConnectionReferenceArtifact;
    fieldSecurityProfile: FieldSecurityProfileArtifact;
    customApi: CustomApiArtifact;
    duplicateRule: DuplicateRuleArtifact;
}
interface CommandDeleteReceipt {
    readonly kind: 'commandRowsDeleted';
    readonly table: string;
    readonly deletedRowIds: ReadonlyArray<string>;
    readonly membership: 'preflightOnly';
    readonly additionalCascadeEffects: 'notEnumerated';
}
type ArtifactType = 'form' | 'view' | 'businessRule' | 'app' | 'command' | 'chart' | 'dashboard' | 'genPage' | 'bpf' | 'environmentVariable' | 'connectionReference' | 'fieldSecurityProfile' | 'customApi' | 'duplicateRule';
declare const ARTIFACT_TYPES: ArtifactType[];
interface ValidationIssue {
    pointer: string;
    rule: string;
    message: string;
    fatal?: boolean;
}
interface ArtifactSummary {
    type: ArtifactType;
    id: string;
    name: string;
    entityLogicalName?: string;
    lastFetched?: string;
    isDirty: boolean;
    queryType?: number;
    isDefault?: boolean;
}
interface FetchArtifactOptions {
    overwrite?: boolean;
}
interface WorkspaceManifest {
    schemaVersion?: number;
    instanceUrl: string;
    createdAt: string;
    lastSyncAt?: string;
    artifacts: ArtifactSummary[];
    baselineMigration?: 'pending' | 'complete';
}
interface ArtifactFilter {
    entityLogicalName?: string;
}
interface ListOptions {
    entityLogicalName?: string;
    formTypes?: Array<'Main' | 'QuickCreate' | 'QuickView' | 'Card'>;
}
type AddPosition = 'start' | 'end' | {
    index: number;
} | {
    before: string;
} | {
    after: string;
};
interface AddElementOptions {
    position?: AddPosition;
}
interface MoveElementOptions {
    index?: number;
}
interface FindResult {
    pointer: string;
    value: unknown;
}
type NodePredicate = (node: unknown, pointer: string) => boolean;
interface PublishScope {
    envelope: 'entity' | 'appmodule' | 'dashboard' | 'webresource' | 'uxagentproject';
    entityLogicalName?: string;
    targetIds?: string[];
    blastRadiusWarning?: 'ENTITY_ENVELOPE_ALSO_SHIPS_UNRELATED_UNPUBLISHED_CHANGES';
}
type PublishState = {
    kind: 'notRequested';
} | {
    kind: 'notApplicable';
} | {
    kind: 'submitted';
} | {
    kind: 'verified';
} | {
    kind: 'failed';
    error: Error;
} | {
    kind: 'unverifiable';
    reason: string;
} | {
    kind: 'unknown';
    error: Error;
} | {
    kind: 'notAttempted';
    reason: 'pushFailed';
};
interface PublishResult {
    type: ArtifactType;
    id: string;
    shipped: boolean;
    publish: PublishState;
    publishScope?: PublishScope;
}
interface PendingPublish {
    scope: PublishScope;
    artifacts: Array<{
        type: ArtifactType;
        id: string;
        workspace: 'recorded' | 'reconciliationRequired';
    }>;
}
interface DiffEntry {
    pointer: string;
    type: 'added' | 'removed' | 'modified';
    oldValue?: unknown;
    newValue?: unknown;
}
interface ArtifactDiff {
    artifactType: ArtifactType;
    artifactId: string;
    changes: DiffEntry[];
}
interface FetchSolutionSkippedComponent {
    componentId: string;
    componentType: number;
    workflowCategory?: number;
    reason: 'unsupported' | 'failed';
    error?: Error;
    detail?: string;
}
interface FetchSolutionResult {
    summaries: ArtifactSummary[];
    skipped: FetchSolutionSkippedComponent[];
}
type DeleteAppCascadeTargetType = 'app' | 'genPageFile' | 'genPage';
interface DeleteAppCascadeTarget {
    type: DeleteAppCascadeTargetType;
    id: string;
}
interface DeleteAppCascadeFailure {
    operation: 'resolve' | 'delete';
    type: DeleteAppCascadeTargetType;
    id?: string;
    error: Error;
}
interface DeleteAppCascadeRetained {
    type: 'genPage';
    id: string;
}
interface DeleteAppCascadeResult {
    success: boolean;
    deleted: DeleteAppCascadeTarget[];
    failures: DeleteAppCascadeFailure[];
    retained: DeleteAppCascadeRetained[];
}
interface CodedPushError extends Error {
    readonly code: string;
    readonly issues?: ReadonlyArray<ValidationIssue>;
}
type NonEmpty<T> = readonly [
    T,
    ...T[]
];
interface PushMutation {
    readonly phase: 'content' | 'state' | 'membership' | 'security' | 'history' | 'rollback';
    readonly operation: 'create' | 'update' | 'delete' | 'action';
    readonly targetId?: string;
}
type Recording<E extends Error = Error> = {
    readonly kind: 'recorded';
} | {
    readonly kind: 'notRecorded';
    readonly error: E;
} | {
    readonly kind: 'notAttempted';
};
interface PushFacts {
    readonly publish: Exclude<PublishState, {
        kind: 'notAttempted';
    }>;
    readonly publishScope?: PublishScope;
    readonly warnings?: ReadonlyArray<string>;
    readonly refreshed?: true;
    readonly appMainForms?: AppMainFormsOutcome;
}
type SavedFollowUp = {
    readonly kind: 'complete';
} | {
    readonly kind: 'partial';
    readonly error: Error;
    readonly effects: ReadonlyArray<PushMutation>;
} | {
    readonly kind: 'unknown';
    readonly error: Error;
    readonly knownEffects: ReadonlyArray<PushMutation>;
};
interface PushIdentity {
    readonly type: ArtifactType;
    readonly id: string;
}
type SavedPushResult = PushIdentity & PushFacts & {
    readonly outcome: 'saved';
    readonly local: Exclude<Recording<CodedPushError>, {
        kind: 'notAttempted';
    }>;
    readonly followUp: SavedFollowUp;
};
type AdoptedPushResult = PushIdentity & Omit<PushFacts, 'publish' | 'publishScope'> & {
    readonly outcome: 'adopted';
    readonly publish: {
        readonly kind: 'notRequested';
    };
    readonly local: Exclude<Recording, {
        kind: 'notAttempted';
    }>;
};
type UnchangedPushResult = PushIdentity & PushFacts & {
    readonly outcome: 'unchanged';
    readonly local: Exclude<Recording, {
        kind: 'notAttempted';
    }>;
};
type RefusedPushResult = PushIdentity & {
    readonly outcome: 'refused';
    readonly error: CodedPushError;
};
type FailedPushResult = PushIdentity & {
    readonly outcome: 'failed';
    readonly error: Error;
};
type PartialPushResult = PushIdentity & Omit<PushFacts, 'publish'> & {
    readonly publish: PublishState;
    readonly outcome: 'partial';
    readonly error: Error;
    readonly effects: NonEmpty<PushMutation>;
    readonly primary: 'notCommitted' | 'committed' | 'compensated';
    readonly local: Recording<CodedPushError>;
};
type UnknownPushResult = PushIdentity & Omit<PushFacts, 'publish'> & {
    readonly publish: PublishState;
    readonly outcome: 'unknown';
    readonly error: Error;
    readonly knownEffects: ReadonlyArray<PushMutation>;
    readonly primary: 'notCommitted' | 'committed' | 'compensated' | 'unknown';
    readonly local: Recording;
};
type SinglePushResult = SavedPushResult | AdoptedPushResult | UnchangedPushResult | RefusedPushResult | FailedPushResult | PartialPushResult | UnknownPushResult;
type NotAttemptedPushResult = PushIdentity & {
    readonly outcome: 'notAttempted';
    readonly reason: 'batchPreparationFailed';
    readonly error: CodedPushError;
};
type PushResult = SinglePushResult | NotAttemptedPushResult;
type PushOutcome = PushResult['outcome'];
interface DeferredDefaultViewEnrichment {
    updated: string[];
    results: PushResult[];
    pendingPublish: PendingPublish[];
}
interface PushPreviewOptions {
    layers?: boolean;
}
type PushPreviewAction = 'create' | 'update' | 'noChange';
type PushPreviewOutcome = 'ready' | 'refused' | 'unknown';
interface PushPreviewFinding {
    code: string;
    message: string;
    issues?: ValidationIssue[];
}
interface PushPreviewObservation {
    guard: 'contentToken' | 'rowToken' | 'parentToken' | 'memberToken' | 'membership' | 'ifMatch' | 'existence' | 'dependency';
    componentName: string;
    componentId?: string;
    held?: string | null;
    server?: string | null;
    status: 'equal' | 'different' | 'missingHeld' | 'missingServer' | 'readFailed' | 'goneOnServer' | 'addedOnServer' | 'absent' | 'present';
    detail?: string;
    notFound?: true;
}
type PushPreviewConcurrencyVerdict = 'current' | 'stale' | 'unknown' | 'absent' | 'exists' | 'notApplicable' | 'notEvaluated';
interface PushPreviewConcurrency {
    verdict: PushPreviewConcurrencyVerdict;
    observations: PushPreviewObservation[];
    remoteChanges?: DiffEntry[];
    remoteChangesError?: PushPreviewFinding;
}
interface PushPreviewLayer {
    order: number;
    solutionName: string;
    publisherName: string;
    overwriteTime?: string;
}
type PushPreviewComponentLayers = {
    status: 'read';
    layers: PushPreviewLayer[];
    hasManagedLayers: boolean;
} | {
    status: 'empty';
} | {
    status: 'notRead';
    reason: 'disabled' | 'new' | 'failed';
};
interface PushPreviewComponent {
    componentName: string;
    componentId?: string;
    identity: 'known' | 'assignedAtWrite';
    operation: 'create' | 'update' | 'delete';
    layers: PushPreviewComponentLayers;
    joinsSolution?: boolean;
}
interface PushPreviewSolution {
    uniqueName: string;
    status: 'found' | 'missing' | 'managed' | 'unreadable';
    appliesToPush: boolean;
}
interface PushPreviewPublish {
    byPush: boolean;
    scope?: PublishScope;
}
interface PushPreview {
    type: ArtifactType;
    id: string;
    action: PushPreviewAction;
    outcome: PushPreviewOutcome;
    refusals: PushPreviewFinding[];
    warnings: PushPreviewFinding[];
    notEvaluated: string[];
    localChanges: DiffEntry[];
    concurrency: PushPreviewConcurrency;
    components: PushPreviewComponent[];
    solution?: PushPreviewSolution;
    publish: PushPreviewPublish;
    requests: number;
}
interface PushAllPreview {
    wouldAttempt: boolean;
    previews: PushPreview[];
    sharedRequests: number;
}
interface PushPreparation {
    readonly type: ArtifactType;
    readonly id: string;
    readonly payload: unknown;
    readonly payloadText: string;
    readonly projection?: TypedArtifact;
    readonly kind: 'create' | 'update';
    readonly version: string | null;
    readonly validators: string | null;
    readonly concurrency?: PushPreparationConcurrency;
}
interface PushPreparationOptions {
    readonly checkRemote?: boolean;
}
type PushPreparationRemoteRisk = 'changed' | 'unknown';
interface PushPreparedOptions {
    readonly acceptRemote?: ReadonlyArray<PushPreparationRemoteRisk>;
}
interface PushPreparationConcurrency {
    readonly verdict: 'unchanged' | 'changed' | 'unknown';
    readonly reason?: 'unreadable' | 'notFound' | 'notCompared';
    readonly previewVerdict: PushPreviewConcurrencyVerdict;
    readonly observations: ReadonlyArray<Readonly<PushPreviewObservation>>;
    readonly remoteChanges?: ReadonlyArray<Readonly<DiffEntry>>;
    readonly remoteChangesError?: Readonly<PushPreviewFinding>;
    readonly findings: ReadonlyArray<Readonly<PushPreviewFinding>>;
    readonly requests: number;
}
interface AuthoringSessionExtensions {
    readonly ensureAppTableComponents: (appId: string, tables: ReadonlyArray<string>) => Promise<{
        added: string[];
        already: string[];
    }>;
    readonly preparePush: (type: ArtifactType, id: string, options?: PushPreparationOptions) => Promise<PushPreparation>;
    readonly pushPrepared: (preparation: PushPreparation, options?: PushPreparedOptions) => Promise<SinglePushResult>;
}
interface CollectionReadLimits {
    readonly maxPages: number;
    readonly maxItems: number;
}
interface CollectionReadOptions {
    readonly collectionLimits?: CollectionReadLimits;
}
interface EntityMetadata {
    logicalName: string;
    schemaName: string;
    displayName: string;
    localizedDisplayName?: Record<number, string>;
    entitySetName: string;
    primaryNameAttribute: string;
    primaryIdAttribute: string;
    primaryImageAttribute?: string;
    isCustomEntity: boolean;
    description?: string;
    columnDetailComplete?: boolean;
    columnDetailVersion?: number;
    attributes: AttributeMetadata[];
    relationships: RelationshipMetadata[];
}
interface AttributeMetadata {
    logicalName: string;
    displayName: string;
    localizedDisplayName?: Record<number, string>;
    displayNameLanguage?: number;
    attributeType: string;
    isCustomAttribute: boolean;
    maxLength?: number;
    options?: Array<{
        value: number;
        label: string;
        localizedLabel?: Record<number, string>;
    }>;
    targets?: string[];
    attributeTypeName?: string;
    isValidForUpdate?: boolean;
    isValidForRead?: boolean;
    attributeOf?: string;
    isSecured?: boolean;
    description?: string;
    choices?: AttributeChoice[];
}
interface AttributeChoice {
    value: number;
    label: string;
    invariantName?: string;
    color?: string;
}
interface RelationshipMetadata {
    schemaName: string;
    type: 'OneToMany' | 'ManyToOne' | 'ManyToMany';
    relatedEntity: string;
    relatedAttribute: string;
}
interface TableSummary {
    logicalName: string;
    schemaName: string;
    displayName: string;
    entitySetName: string;
    isCustom: boolean;
}
interface ColumnSummary {
    logicalName: string;
    schemaName: string;
    displayName: string;
    attributeType: string;
    isCustom: boolean;
}
interface FindTablesOptions {
    customOnly?: boolean;
    top?: number;
}
interface EnvironmentLanguages {
    baseLanguage: number;
    available: number[];
    provisioned: number[];
}
interface PushArtifactOptions {
    recoverLostView?: 'adoptExact';
}
type OwnershipType = 'UserOwned' | 'OrganizationOwned';
type LocalizedText = Record<number, string>;
type LabelText = string | LocalizedText;
type DateTimeBehavior = 'UserLocal' | 'DateOnly' | 'TimeZoneIndependent';
interface CreateTableOptions$1 {
    schemaName: string;
    readBackAttempts?: number;
    readBackDelayMs?: number;
    displayName: LabelText;
    pluralName?: LabelText;
    description?: LabelText;
    ownership?: OwnershipType;
    primaryColumnSchemaName?: string;
    primaryColumnDisplayName?: LabelText;
    primaryColumnMaxLength?: number;
    primaryColumnAutoNumberFormat?: string;
    primaryColumnRequired?: 'None' | 'ApplicationRequired' | 'Recommended';
    hasNotes?: boolean;
    hasActivities?: boolean;
    columns?: CreateColumnOptions$1[];
    languageCode?: number;
    searchEnabled?: boolean;
}
interface CreateTableResult {
    logicalName: string;
    metadataId: string;
    entitySetName: string;
    primaryIdAttribute: string;
    primaryNameAttribute: string;
    primaryColumnRequired?: 'None' | 'ApplicationRequired' | 'Recommended';
}
type ColumnType = 'string' | 'memo' | 'integer' | 'bigint' | 'decimal' | 'double' | 'money' | 'boolean' | 'dateTime' | 'choice' | 'multiChoice' | 'file' | 'image' | 'autonumber';
type ColumnSourceType = 'Simple' | 'Calculated' | 'Rollup';
type ColumnVisualizationType = 'None' | 'RadialDial' | 'LineChart' | 'HeatMap' | 'StarRating';
interface ColumnOption {
    value: number;
    label: LabelText;
}
interface CreateColumnOptions$1 {
    schemaName: string;
    displayName: LabelText;
    type: ColumnType;
    required?: 'None' | 'ApplicationRequired' | 'Recommended';
    description?: LabelText;
    maxLength?: number;
    stringFormat?: string;
    minValue?: number;
    maxValue?: number;
    precision?: number;
    dateFormat?: 'DateOnly' | 'DateAndTime';
    dateTimeBehavior?: DateTimeBehavior;
    integerFormat?: 'None' | 'Duration' | 'TimeZone' | 'Language' | 'Locale';
    trueLabel?: LabelText;
    falseLabel?: LabelText;
    defaultValue?: boolean;
    options?: ColumnOption[];
    globalChoiceMetadataId?: string;
    maxSizeKb?: number;
    isPrimaryImage?: boolean;
    autoNumberFormat?: string;
    sourceType?: ColumnSourceType;
    formulaDefinition?: string;
    visualization?: ColumnVisualizationType;
    isValidForCreate?: boolean;
    isValidForUpdate?: boolean;
    isValidForRead?: boolean;
    languageCode?: number;
    isSecured?: boolean;
}
interface CustomerColumnOptions$1 {
    schemaName: string;
    displayName: LabelText;
    required?: 'None' | 'ApplicationRequired' | 'Recommended';
    accountRelationshipName?: string;
    contactRelationshipName?: string;
    languageCode?: number;
}
interface InsertStatusValueOptions$1 {
    label: LabelText;
    stateCode?: number;
    value?: number;
    color?: string;
    languageCode?: number;
}
interface CreateColumnResult {
    logicalName: string;
    metadataId: string;
}
interface UpdateColumnOptions$1 {
    displayName?: LabelText;
    description?: LabelText;
    required?: 'None' | 'ApplicationRequired' | 'Recommended';
    maxLength?: number;
    autoNumberFormat?: string;
    defaultValue?: boolean;
    integerFormat?: 'None' | 'Duration' | 'TimeZone' | 'Language' | 'Locale';
    dateTimeBehavior?: DateTimeBehavior;
    isValidForCreate?: boolean;
    isValidForUpdate?: boolean;
    isValidForRead?: boolean;
    languageCode?: number;
    isSecured?: boolean;
}
interface CreateGlobalOptionSetOptions$1 {
    name: string;
    displayName: LabelText;
    options: ColumnOption[];
    description?: LabelText;
    languageCode?: number;
}
interface CreateGlobalOptionSetResult {
    name: string;
    metadataId: string;
}
interface CreateAlternateKeyOptions$1 {
    schemaName: string;
    displayName: LabelText;
    keyAttributes: string[];
    languageCode?: number;
}
interface CreateAlternateKeyResult {
    logicalName: string;
    metadataId: string;
}
interface UpdateTableOptions$1 {
    displayName?: LabelText;
    pluralName?: LabelText;
    description?: LabelText;
    auditEnabled?: boolean;
    duplicateDetectionEnabled?: boolean;
    changeTrackingEnabled?: boolean;
    quickCreateEnabled?: boolean;
    iconVectorName?: string;
    iconSmallName?: string;
    iconMediumName?: string;
    iconLargeName?: string;
    languageCode?: number;
    searchEnabled?: boolean;
}
type RelationshipType = 'OneToMany' | 'ManyToMany';
interface CreateRelationshipOptions$1 {
    type: RelationshipType;
    schemaName: string;
    referencedEntity?: string;
    referencingEntity?: string;
    lookupSchemaName?: string;
    lookupDisplayName?: LabelText;
    lookupRequired?: 'None' | 'ApplicationRequired' | 'Recommended';
    entity1?: string;
    entity2?: string;
    intersectEntityName?: string;
    languageCode?: number;
}
interface CreateRelationshipResult {
    schemaName: string;
    metadataId: string;
    lookupLogicalName?: string;
}
type RecordData = Record<string, unknown>;
interface CreateRecordResult {
    id: string;
    entityType: string;
}
interface QueryRecordsOptions {
    select?: string[];
    filter?: string;
    top?: number;
    orderBy?: string;
    expand?: string;
    fetchXml?: string;
    paginate?: boolean;
}
type RecordQueryResult = RecordData[] & {
    readonly hasMore: boolean;
};
type UpsertKey = {
    id: string;
} | {
    key: string;
    value: string | number;
};
interface UpsertRecordOptions {
    reportCreated?: boolean;
}
interface UpsertRecordResult {
    id: string;
    created: boolean | undefined;
}
interface AssociateOptions {
    relationshipName: string;
    targetEntity: string;
    targetId: string;
}
type RecordWriteOutcomeKind = 'done' | 'alreadyExists' | 'notFound' | 'refused' | 'unknown';
type RecordWriteCode = 'RECORD_ALREADY_EXISTS' | 'RECORD_EXISTS_UNPROVEN' | 'RECORD_CLIENT_IDS_UNSUPPORTED' | 'RECORD_NOT_FOUND' | 'RECORD_WRITE_REFUSED' | 'RECORD_WRITE_UNKNOWN';
interface RecordWriteOutcome {
    readonly outcome: RecordWriteOutcomeKind;
    readonly operation: 'create' | 'delete';
    readonly entityLogicalName: string;
    readonly id?: string;
    readonly ids: ReadonlyArray<string>;
    readonly code?: RecordWriteCode;
    readonly serverCode?: string;
    readonly status?: number;
    readonly retryable?: boolean;
    readonly sent?: false;
    readonly wroteNothing?: true;
    readonly proof?: 'absent' | 'differs' | 'unprovable' | 'unreadable';
    readonly differs?: ReadonlyArray<string>;
    readonly rows?: ReadonlyArray<RecordWriteOutcome>;
    readonly groups?: ReadonlyArray<RecordWriteGroup>;
}
interface RecordWriteGroup {
    readonly entityLogicalName: string;
    readonly state: 'committed' | 'rolledBack' | 'unknown' | 'notSent';
    readonly ids: ReadonlyArray<string>;
    readonly rows?: ReadonlyArray<RecordWriteOutcome>;
}
type RecordIdsBeforeSend = (ids: ReadonlyArray<string>) => void | Promise<void>;
interface CreateRecordOptions {
    clientId: true | string;
    beforeSend?: RecordIdsBeforeSend;
}
interface CreateRecordsBulkOptions {
    clientIds: true | ReadonlyArray<string>;
    beforeSend?: RecordIdsBeforeSend;
}
interface RecordCreated extends CreateRecordResult, Omit<RecordWriteOutcome, 'outcome' | 'id'> {
    readonly outcome: 'done' | 'alreadyExists';
}
interface RecordsCreated {
    readonly ids: string[];
    readonly rows: ReadonlyArray<RecordWriteOutcome & {
        readonly outcome: 'done' | 'alreadyExists';
        readonly id: string;
    }>;
}
type RemoteDeleteCode = 'ARTIFACT_DELETE_NOT_FOUND' | 'ARTIFACT_DELETE_IN_USE' | 'ARTIFACT_DELETE_SYSTEM_MANAGED' | 'ARTIFACT_DELETE_REFUSED' | 'ARTIFACT_DELETE_UNKNOWN' | 'ARTIFACT_DELETE_INCOMPLETE';
interface RemoteDeleteOutcome {
    readonly outcome: Exclude<RecordWriteOutcomeKind, 'alreadyExists'>;
    readonly operation: 'delete';
    readonly artifactType: ArtifactType;
    readonly id: string;
    readonly code?: RemoteDeleteCode;
    readonly serverCode?: string;
    readonly status?: number;
    readonly sent?: false;
    readonly applied?: number;
    readonly retryable?: boolean;
}
type RemoteDeleteDone = RemoteDeleteOutcome & {
    readonly outcome: 'done' | 'notFound';
};
type CommandRemoteDeleted = CommandDeleteReceipt & RemoteDeleteDone;
interface RemoteDeleteOptions {
    readonly recoverMissingSitemap?: boolean;
}
type RemoteDeleteWithRecovery = RemoteDeleteDone & RemoteDeleteRecovery;
interface RemoteDeleteRecovery {
    recovered: null | {
        kind: 'missingSitemap';
        sitemapId: string;
    };
    deletion?: CommandDeleteReceipt;
}
interface RemoteDeleteOperation {
    (type: 'command', id: string): Promise<CommandRemoteDeleted>;
    (type: Exclude<ArtifactType, 'command'>, id: string): Promise<RemoteDeleteDone>;
    (type: ArtifactType, id: string): Promise<RemoteDeleteDone | CommandRemoteDeleted>;
    (type: ArtifactType, id: string, options: RemoteDeleteOptions): Promise<RemoteDeleteWithRecovery>;
}
type WorkspaceKey = readonly [
    string,
    ...string[]
];
interface WorkspaceStorage {
    readText(key: WorkspaceKey): Promise<string | null>;
    writeTextAtomic(key: WorkspaceKey, text: string): Promise<void>;
    replaceTextIf?(key: WorkspaceKey, expected: string, text: string): Promise<boolean>;
    deleteFile(key: WorkspaceKey): Promise<void>;
    deleteByPrefix(prefix: WorkspaceKey): Promise<void>;
    ensureContainer?(prefix: WorkspaceKey): Promise<void>;
    exists?(key: WorkspaceKey): Promise<boolean>;
}
interface AuthoringSessionOptions {
    readonly workspaceStorage: WorkspaceStorage;
    readonly languageCode?: number;
    readonly cacheStalenessMs?: number;
    readonly createRecovery?: 'adoptExact';
    readonly typescript?: GenPageTypeScriptProvider;
    readonly genPageIteration?: GenPageIteration;
    readonly collectionLimits?: CollectionReadLimits;
}
interface AuthoringSession extends AuthoringSessionExtensions {
    readonly deleteRemoteArtifact: RemoteDeleteOperation;
    initWorkspace(): Promise<void>;
    getManifest(): Promise<WorkspaceManifest>;
    cleanWorkspace(): Promise<void>;
    fetchArtifact(type: ArtifactType, id: string, options?: FetchArtifactOptions): Promise<TypedArtifact>;
    fetchArtifactList(type: ArtifactType, options?: ListOptions): Promise<ArtifactSummary[]>;
    fetchSolution(solutionId: string): Promise<FetchSolutionResult>;
    fetchEntityMetadata(entityLogicalName: string): Promise<EntityMetadata>;
    generateGenPageRuntimeTypes(dataSources: ReadonlyArray<string>, options?: GenPageRuntimeTypesOptions): Promise<string>;
    getArtifact(type: ArtifactType, id: string): Promise<TypedArtifact>;
    queryTree(type: ArtifactType, id: string, pointer: string): Promise<unknown>;
    findElements(type: ArtifactType, id: string, predicate: NodePredicate): Promise<FindResult[]>;
    listArtifacts(type?: ArtifactType, filter?: ArtifactFilter): Promise<ArtifactSummary[]>;
    getEntityMetadata(entityLogicalName: string): Promise<EntityMetadata>;
    getFieldMetadata(entityLogicalName: string, fieldName: string): Promise<AttributeMetadata>;
    updateElement(type: ArtifactType, id: string, pointer: string, patch: unknown): Promise<TypedArtifact>;
    addElement(type: ArtifactType, id: string, parentPointer: string, element: unknown, options?: AddElementOptions): Promise<TypedArtifact>;
    moveElement(type: ArtifactType, id: string, sourcePointer: string, targetPointer: string, options?: MoveElementOptions): Promise<TypedArtifact>;
    removeElement(type: ArtifactType, id: string, pointer: string): Promise<TypedArtifact>;
    createArtifact(type: ArtifactType, definition: Partial<TypedArtifact>): Promise<TypedArtifact>;
    deleteArtifact(type: ArtifactType, id: string): Promise<void>;
    getDirtyArtifacts(): Promise<ArtifactSummary[]>;
    diffArtifact(type: ArtifactType, id: string): Promise<ArtifactDiff>;
    publishArtifact(type: ArtifactType, id: string, options?: {
        verify?: boolean;
    }): Promise<PublishResult>;
    publishArtifacts(targets: ReadonlyArray<{
        type: ArtifactType;
        id: string;
    }>, options?: {
        verify?: boolean;
    }): Promise<PublishResult[]>;
    pushArtifact(type: ArtifactType, id: string, options?: PushArtifactOptions): Promise<SinglePushResult>;
    pushAll(): Promise<PushResult[]>;
    previewPush(type: ArtifactType, id: string, options?: PushPreviewOptions): Promise<PushPreview>;
    previewPushAll(options?: PushPreviewOptions): Promise<PushAllPreview>;
    deleteAppCascade(appModuleId: string, appModuleIdUnique: string): Promise<DeleteAppCascadeResult>;
    enrichDefaultViews(entityLogicalName: string, columns: Array<{
        name: string;
        width?: number;
        order?: number;
        relatedEntity?: string;
        sourceAttribute?: string;
    }>, options?: {
        excludeViewIds?: string[];
        publish?: true;
    }): Promise<{
        updated: string[];
    }>;
    enrichDefaultViews(entityLogicalName: string, columns: Array<{
        name: string;
        width?: number;
        order?: number;
        relatedEntity?: string;
        sourceAttribute?: string;
    }>, options: {
        excludeViewIds?: string[];
        publish: false;
    }): Promise<DeferredDefaultViewEnrichment>;
    setAppTheme(appId: string, theme: AppTheme | null, options?: SetAppThemeOptions): Promise<SetAppThemeResult>;
    setFormSecurityRoles(formId: string, options: FormSecurityRolesOptions): Promise<void>;
    getFormSecurityRoles(formId: string): Promise<FormSecurityRolesOptions | undefined>;
    dispose(): void;
}
type AuthoringSessionView = Omit<AuthoringSession, 'dispose'>;
interface HttpClient {
    get(url: string, options?: RequestOptions): Promise<HttpResponse>;
    post(url: string, body: unknown, options?: RequestOptions): Promise<HttpResponse>;
    patch(url: string, body: unknown, options?: RequestOptions): Promise<HttpResponse>;
    delete(url: string, options?: RequestOptions): Promise<HttpResponse>;
    put?(url: string, body: unknown, options?: RequestOptions): Promise<HttpResponse>;
    postRaw?(url: string, body: string, options?: RequestOptions): Promise<HttpResponse>;
    patchRaw?(url: string, body: Uint8Array, options?: RequestOptions): Promise<HttpResponse>;
}
interface RequestOptions {
    headers?: Record<string, string>;
}
interface HttpResponse {
    status: number;
    headers: Record<string, string>;
    body: unknown;
}
declare const dataverseConnectionBrand: unique symbol;
interface DataverseConnection {
    readonly [dataverseConnectionBrand]: never;
}
interface DataverseStopSignal {
    readonly aborted: boolean;
    addEventListener(type: 'abort', listener: () => void, options?: {
        readonly once?: boolean;
    }): void;
    removeEventListener(type: 'abort', listener: () => void): void;
}
type DataverseHostLogLevel = 'debug' | 'info' | 'warn' | 'error';
type DataverseHostLogData = Readonly<Record<string, string | number | boolean>>;
interface DataverseHostUrl {
    readonly protocol: string;
    readonly host: string;
    readonly origin: string;
}
interface DataverseHost {
    readonly now?: () => number;
    readonly randomUUID?: () => string;
    readonly sleep?: (ms: number, signal?: DataverseStopSignal) => Promise<void>;
    readonly parseUrl?: (text: string) => DataverseHostUrl | undefined;
    readonly log?: (level: DataverseHostLogLevel, message: string, data?: DataverseHostLogData) => void;
    readonly signal?: DataverseStopSignal;
    readonly sha256?: (bytes: Uint8Array) => string;
}
interface DataverseConnectionBinding {
    readonly instanceUrl: string;
    readonly httpClient: HttpClient;
    readonly readConcurrency?: number;
    readonly signal?: DataverseStopSignal;
    readonly deadlockResend?: boolean;
    readonly languageCode?: number;
    readonly host?: DataverseHost;
}
interface DataverseRequest {
    readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    readonly path: string;
    readonly body?: unknown;
    readonly headers?: Readonly<Record<string, string>>;
}
interface DataverseChangeSetOperation {
    readonly method: 'POST' | 'PATCH' | 'DELETE';
    readonly path: string;
    readonly body?: unknown;
    readonly headers?: Readonly<Record<string, string>>;
}
declare function createAuthoringSession(connection: DataverseConnection, options: AuthoringSessionOptions): AuthoringSession;
declare function withSessionTransport(session: AuthoringSession | AuthoringSessionView, wrap: (transport: HttpClient) => HttpClient): AuthoringSessionView;
interface ConnectionInfo {
    connectionId: string;
    displayName: string;
    connectorId: string;
    connectorName: string;
    statuses: string[];
}
interface ConnectorOperationSummary {
    name: string;
    summary: string | null;
}
interface ConnectorOperations {
    operations: ConnectorOperationSummary[];
}
interface ConnectorOperationParameter {
    name: string;
    required: boolean;
}
interface ConnectorOperationSchema {
    operation: string;
    parameters: ConnectorOperationParameter[];
    response: unknown;
}
interface ConnectorTableSummary {
    name: string;
    displayName: string | null;
    id: string;
}
interface ConnectorTables {
    tables: ConnectorTableSummary[];
}
interface ConnectorTableColumn {
    name: string;
    type: string;
    required: boolean;
}
interface ConnectorTableSchema {
    table: string;
    columns: ConnectorTableColumn[];
}
type SchemaWriteOutcomeKind = RecordWriteOutcomeKind;
type SchemaComponent = 'table' | 'column' | 'relationship' | 'choice';
type SchemaWriteCode = 'SCHEMA_ALREADY_EXISTS' | 'SCHEMA_NOT_FOUND' | 'SCHEMA_NAME_CONFLICT' | 'SCHEMA_IN_USE' | 'SCHEMA_SYSTEM_MANAGED' | 'SCHEMA_WRITE_REFUSED' | 'SCHEMA_WRITE_UNKNOWN' | 'SCHEMA_WRITE_INCOMPLETE';
interface SchemaWriteOutcome {
    readonly outcome: SchemaWriteOutcomeKind;
    readonly operation: 'create' | 'delete';
    readonly component: SchemaComponent;
    readonly names: ReadonlyArray<string>;
    readonly entityLogicalName?: string;
    readonly id?: string;
    readonly code?: SchemaWriteCode;
    readonly serverCode?: string;
    readonly status?: number;
    readonly sent?: false;
    readonly refusedName?: string;
    readonly retryable?: boolean;
}
type SchemaWriteDone = SchemaWriteOutcome & {
    readonly outcome: 'done';
};
interface TableCreated extends CreateTableResult, Omit<SchemaWriteOutcome, 'outcome'> {
    readonly outcome: 'done';
}
interface ColumnCreated extends CreateColumnResult, Omit<SchemaWriteOutcome, 'outcome'> {
    readonly outcome: 'done';
}
interface RelationshipCreated extends CreateRelationshipResult, Omit<SchemaWriteOutcome, 'outcome'> {
    readonly outcome: 'done';
}
interface GlobalOptionSetCreated extends CreateGlobalOptionSetResult, Omit<SchemaWriteOutcome, 'outcome'> {
    readonly outcome: 'done' | 'alreadyExists';
}
type WebResourceType = 'html' | 'css' | 'js' | 'xml' | 'png' | 'jpg' | 'gif' | 'xsl' | 'ico' | 'svg' | 'resx';
interface CreateWebResourceOptions {
    name: string;
    type: WebResourceType;
    displayName?: string;
    description?: string;
    content?: string;
    contentBase64?: string;
    publish?: boolean;
}
interface CreateWebResourceResult {
    id: string;
    name: string;
}
interface UpdateWebResourceOptions {
    displayName?: string;
    description?: string;
    content?: string;
    contentBase64?: string;
    publish?: boolean;
}
interface AppSettingRow {
    id: string;
    name: string;
    value: string;
    displayName?: string;
}
type AppSettingWriteOutcome = 'created' | 'updated' | 'unchanged';
declare const HEADER_NAV_BOOLEAN_RULE = "headerAndNavigationRefresh-must-be-boolean";
interface CreatePublisherOptions {
    uniqueName: string;
    friendlyName: string;
    prefix: string;
    optionValuePrefix?: number;
    description?: string;
    publisherId?: string;
}
interface CreatePublisherResult {
    id: string;
    uniqueName: string;
}
interface CreateSolutionOptions {
    uniqueName: string;
    friendlyName: string;
    publisherId: string;
    version?: string;
    description?: string;
    solutionId?: string;
}
interface CreateSolutionResult {
    id: string;
    uniqueName: string;
}
interface SolutionInfo {
    solutionId: string;
    uniqueName: string;
    friendlyName: string;
    version: string;
    isManaged: boolean;
    publisherId: string;
    publisherUniqueName: string;
    publisherPrefix: string;
    publisherOptionValuePrefix: number;
}
interface AddSolutionComponentOptions {
    componentId: string;
    componentType: number;
    solutionUniqueName: string;
    addRequiredComponents?: boolean;
    doNotIncludeSubcomponents?: boolean;
}
interface ExportSolutionOptions {
    solutionName: string;
    managed?: boolean;
}
interface ExportSolutionResult {
    base64: string;
}
interface ImportSolutionOptions {
    base64: string;
    overwriteUnmanagedCustomizations: boolean;
    publishWorkflows: boolean;
    importJobId?: string;
    deploymentSettings?: SolutionDeploymentSettings;
}
interface ImportSolutionResult {
    appliedSettings?: {
        environmentVariables: string[];
        connectionReferences: string[];
    };
    warnings?: string[];
}
interface EnvironmentVariableSetting {
    SchemaName: string;
    Value: string;
    DefaultValue?: string;
    TypeId?: number;
    IsRequired?: boolean;
    Name?: unknown;
}
interface ConnectionReferenceSetting {
    LogicalName: string;
    ConnectionId: string;
    ConnectorId?: string;
}
interface SolutionDeploymentSettings {
    EnvironmentVariables?: EnvironmentVariableSetting[];
    ConnectionReferences?: ConnectionReferenceSetting[];
    Workflows?: ReadonlyArray<never>;
    CanvasApps?: ReadonlyArray<never>;
    CopilotAgents?: ReadonlyArray<never>;
    $schema?: string;
}
interface DeploymentSettingsTemplateOptions {
    base64: string;
}
interface DeploymentSettingsTemplate {
    settings: {
        EnvironmentVariables: EnvironmentVariableSetting[];
        ConnectionReferences: ConnectionReferenceSetting[];
    };
    warnings?: string[];
}
interface SettingScope {
    appUniqueName?: string;
    solutionUniqueName?: string;
}
interface SettingValue {
    value: string;
    dataType: number;
}
interface FeatureState {
    enabled: boolean;
    setting: string;
    value: string;
}
interface AiReadiness {
    formFill: FeatureState;
    formFillSuggestions: FeatureState;
    formFillSmartPaste: FeatureState;
    formFillFiles: FeatureState;
    nlSearch: FeatureState;
    nlChart: FeatureState;
    summaries: FeatureState;
    m365: FeatureState;
}
type AppAiFeatureValue = boolean | number | string;
interface AppAiFlags {
    formFill?: AppAiFeatureValue;
    formFillSuggestions?: AppAiFeatureValue;
    formFillSmartPaste?: AppAiFeatureValue;
    formFillFiles?: AppAiFeatureValue;
    nlSearch?: AppAiFeatureValue;
    nlChart?: AppAiFeatureValue;
    m365?: AppAiFeatureValue;
}
interface AppAiFeatureOutcome {
    feature: string;
    setting: string;
    requestedValue: string;
    effectiveValue?: string;
    appOverrideExists?: boolean;
    status: 'applied' | 'skipped' | 'notPersisted' | 'unverified' | 'failed';
    pendingPublish?: true;
    reason?: string;
}
interface SetAppAiFeaturesOptions extends SettingScope {
    verifyAttempts?: number;
    verifyDelayMs?: number;
    appModuleId?: string;
}
interface SetAppAiFeaturesResult {
    applied: string[];
    skipped: string[];
    notPersisted: string[];
    unverified: string[];
    failed: string[];
    outcomes: AppAiFeatureOutcome[];
}
interface PromptColumn {
    logical: string;
    display: string;
}
interface PromptSpec {
    instruction: string;
    entityLogicalName: string;
    primaryKey: string;
    columns: PromptColumn[];
    outputFormat?: 'text';
    recordRetrievalLimit?: number;
    temperature?: number;
    enableReasoning?: boolean;
}
interface RemoveRowSummaryResult {
    removed: boolean;
}
type ArtifactKind = 'app' | 'dashboard' | 'command' | 'form' | 'chart' | 'view' | 'genPage' | 'webResource' | 'solution' | 'environmentVariable' | 'connectionReference' | 'fieldSecurityProfile' | 'customApi' | 'duplicateRule';
type FindableKind = 'view' | 'chart' | 'form' | 'app' | 'dashboard' | 'command' | 'genPage' | 'environmentVariable' | 'connectionReference' | 'fieldSecurityProfile' | 'customApi' | 'duplicateRule';
interface ArtifactIdentity {
    name?: string;
    entity?: string;
    uniqueName?: string;
}
interface ResolvedArtifact {
    id: string;
    name?: string;
    entity?: string;
    appModuleIdUnique?: string;
}
interface SeedBind {
    navProperty: string;
    parentEntity: string;
    parentIndex: number;
}
interface SeedRecord {
    body: RecordData;
    binds?: SeedBind[];
}
interface SeedEntityGroup {
    entityLogical: string;
    matchOn?: string;
    records: SeedRecord[];
}
interface SeedRecordGraphOptions {
    entitySetFor?: (entityLogical: string) => Promise<string> | string;
    createdIds?: Record<string, string[]>;
    clientIds?: true | Readonly<Record<string, ReadonlyArray<string>>>;
    beforeSend?: (ids: Readonly<Record<string, ReadonlyArray<string>>>) => void | Promise<void>;
}
interface SeedRecordGraphOutcomes {
    outcomes: Record<string, RecordsCreated['rows']>;
}
type AccessLevel = 'read' | 'create' | 'write' | 'delete' | 'append' | 'appendTo' | 'assign' | 'share';
type PrivilegeScope = 'user' | 'businessUnit' | 'parentChild' | 'organization';
interface EntityPrivilege {
    entity: string;
    access: AccessLevel[];
    scope?: PrivilegeScope;
}
interface JobToBeDone {
    name: string;
    description?: string;
    privileges: EntityPrivilege[];
}
interface RoleAssignment {
    teams?: string[];
    users?: string[];
}
interface CreateRoleOptions {
    name: string;
    businessUnitId?: string;
    privileges?: EntityPrivilege[];
    assignTo?: RoleAssignment;
}
interface PersonaRoleSpec {
    persona: string;
    businessUnitId?: string;
    jobs: JobToBeDone[];
    additionalPrivileges?: EntityPrivilege[];
    assignTo?: RoleAssignment;
}
interface AppliedPrivilege {
    entity: string;
    privilegeName: string;
    privilegeType: string;
    scope: PrivilegeScope;
}
interface RoleResult {
    roleId: string;
    name: string;
    reused: boolean;
    appliedPrivileges: AppliedPrivilege[];
    assignedTeams: string[];
    assignedUsers: string[];
}
interface EntityPrivilegeInfo {
    name: string;
    privilegeId: string;
    privilegeType: string;
    access?: AccessLevel;
    scopes: PrivilegeScope[];
}
interface CommandInspectOptions {
    find?: CommandControlQuery[];
    appModuleId?: string;
}
interface DashboardInspectOptions {
    expected?: DashboardArtifact;
}
type ArtifactInspection = CommandInspection | DashboardInspection;
type CommandSurface = 'form' | 'homeGrid' | 'subGrid' | 'associatedGrid';
type CommandRowKind = 'button' | 'flyout' | 'split' | 'group' | 'unknown';
type CommandPlacement = 'served' | 'disabled' | 'unhosted' | 'undetermined';
type CommandDiagnosticCode = 'UNSUPPORTED_LOCATION' | 'UNKNOWN_KIND' | 'INVALID_PARENT_KIND' | 'CYCLE' | 'PARENT_NOT_IN_BAR' | 'LOCATION_MISMATCH' | 'MIXED_APP_SCOPE' | 'ANCESTOR_NOT_SERVED' | 'ANCESTOR_UNDETERMINED' | 'DUPLICATE_PROJECTED_ID' | 'NOT_PROJECTED';
interface CommandInspection {
    type: 'command';
    id: string;
    tableId: string;
    observedAt: string;
    rows: CommandRowObservation[];
    diagnostics: CommandInspectionDiagnostic[];
    found?: CommandControlMatch[];
}
interface CommandRowObservation {
    rowId: string;
    projectedId: string;
    name: string;
    kind: CommandRowKind;
    label: string;
    groupTitle: string | null;
    location: number | null;
    surface: CommandSurface | null;
    placement: CommandPlacement;
    audienceAppId: string | null;
    scope: 'table' | 'app';
    appModuleId: string | null;
    parentRowId: string | null;
    ancestors: string[];
    menuPath: string[];
    hidden: boolean;
    ancestorHidden: boolean;
    disabled: boolean;
    managed: boolean;
    sequence: number | null;
    action?: CommandJavaScriptAction;
    pointer: string | null;
    diagnostics: CommandDiagnosticCode[];
}
interface CommandInspectionDiagnostic {
    code: CommandDiagnosticCode;
    rowIds: string[];
    message: string;
}
interface CommandControlQuery {
    rowId?: string;
    surface: CommandSurface;
    label?: string;
    menuPath?: string[];
    kind?: 'button' | 'flyout' | 'split';
}
interface CommandControlMatch {
    query: CommandControlQuery;
    identity: 'row' | 'caption';
    verdict: 'present' | 'missing' | 'ambiguous' | 'misplaced' | 'indeterminate';
    rowIds: string[];
    elsewhere: string[];
    uncertain: string[];
    hidden: boolean;
    ancestorHidden: boolean;
}
type DashboardInspectionReason = 'KIND' | 'CONTENT' | 'IDENTITY_MISMATCH' | 'SCHEMA' | 'READ_FAILED' | 'PAIRING' | 'COMPARISON_NOT_ESTABLISHED' | 'LANGUAGES_UNREADABLE';
interface DashboardInspection {
    type: 'dashboard';
    id: string;
    observedAt: string;
    observation: 'missing' | 'present' | 'matching' | 'conflicting' | 'unreadable';
    reasonCode?: DashboardInspectionReason;
    artifact?: DashboardArtifact;
    differences?: string[];
    reason?: string;
}
interface SearchSettings {
    environment: SearchEnvironmentSettings;
    tables: SearchTableSettings[];
}
interface SearchEnvironmentSettings {
    dataverseSearchEnabled: boolean;
    indexStatus: SearchIndexStatus;
    quickFindRecordLimitEnabled: boolean;
    gridSearchUsesQuickFindView: boolean;
}
type SearchIndexStatus = 'notProvisioned' | 'provisioningInProgress' | 'provisioned' | 'unknown';
interface SearchTableSettings {
    entityLogicalName: string;
    syncToSearchIndex: boolean;
    changeTrackingEnabled: boolean;
    searchEnabled: boolean;
    canEnableSearch: boolean;
    configuredSearchableColumns: string[];
    configuredIndexFieldCount: number;
}
interface GetSearchSettingsOptions {
    tables?: string[];
}
type DataFixValue = string | number | boolean | null | ReadonlyArray<number> | DataFixLookupValue;
interface DataFixLookupValue {
    readonly table: string;
    readonly id: string;
}
type DataFixValues = Readonly<Record<string, DataFixValue>>;
interface DataFixByFilter {
    readonly table: string;
    readonly filter: string;
    readonly set: DataFixValues;
    readonly maxRows?: number;
}
interface DataFixByRows {
    readonly table: string;
    readonly rows: ReadonlyArray<DataFixRowRequest>;
}
interface DataFixRowRequest {
    readonly id: string;
    readonly set: DataFixValues;
    readonly etag?: string;
}
type DataFixRequest = DataFixByFilter | DataFixByRows;
type DataFixColumnKind = 'string' | 'memo' | 'integer' | 'decimal' | 'double' | 'money' | 'boolean' | 'choice' | 'state' | 'status' | 'multiSelect' | 'dateTime' | 'lookup';
interface DataFixColumn {
    readonly logicalName: string;
    readonly kind: DataFixColumnKind;
    readonly dateTimeBehavior?: 'UserLocal' | 'DateOnly' | 'TimeZoneIndependent';
    readonly precisionSource?: 'column' | 'organization' | 'currency';
    readonly lookupTarget?: {
        readonly table: string;
        readonly entitySetName: string;
        readonly navigationProperty: string;
    };
}
interface DataFixTable {
    readonly logicalName: string;
    readonly entitySetName: string;
    readonly primaryIdAttribute: string;
    readonly primaryNameAttribute: string;
}
type DataFixSelection = {
    readonly by: 'filter';
    readonly filter: string;
    readonly maxRows: number;
    readonly matched: number;
} | {
    readonly by: 'rows';
    readonly requested: number;
} | {
    readonly by: 'revert';
    readonly ofPlanId: string;
};
interface DataFixRow {
    readonly id: string;
    readonly etag: string;
    readonly name: string | null;
    readonly numericPrecision?: Readonly<Record<string, number>>;
    readonly before: DataFixValues;
    readonly after: DataFixValues;
}
interface DataFixExcludedRow {
    readonly id: string;
    readonly column: string;
    readonly reason: 'incompleteRead' | 'unsafeValue' | 'precisionUnknown' | 'invalidValue';
}
interface DataFixPlan {
    readonly kind: 'dataFixPlan';
    readonly version: 1;
    readonly planId: string;
    readonly createdAt: string;
    readonly instanceUrl: string;
    readonly table: DataFixTable;
    readonly selection: DataFixSelection;
    readonly columns: ReadonlyArray<DataFixColumn>;
    readonly rows: ReadonlyArray<DataFixRow>;
    readonly unchanged: ReadonlyArray<string>;
    readonly excluded: ReadonlyArray<DataFixExcludedRow>;
    readonly missing: ReadonlyArray<string>;
    readonly staleSinceRead: ReadonlyArray<string>;
}
interface ApplyDataFixOptions {
    readonly batchSize?: number;
    readonly maxThrottleWaitMs?: number;
    readonly beforeBatch?: DataFixBeforeBatch;
    readonly afterBatch?: DataFixAfterBatch;
}
interface DataFixBatch {
    readonly index: number;
    readonly ids: ReadonlyArray<string>;
    readonly bytes: number;
}
interface DataFixBatchOutcome extends DataFixBatch {
    readonly outcome: Extract<RecordWriteOutcomeKind, 'done' | 'refused' | 'unknown'>;
    readonly rows: ReadonlyArray<DataFixRowOutcome>;
    readonly httpStatus?: number;
    readonly sent?: false;
}
type DataFixBeforeBatch = (batch: DataFixBatch) => void | Promise<void>;
type DataFixAfterBatch = (batch: DataFixBatchOutcome) => void | Promise<void>;
type DataFixRowStatus = 'applied' | 'conflict' | 'gone' | 'failed' | 'unknown' | 'notAttempted';
type DataFixDiagnostic = 'absenceNotConfirmed' | 'echoMissing' | 'echoIdentityMismatch' | 'echoFieldMissing' | 'echoValueUnsafe' | 'echoTokenMissing';
interface DataFixRowOutcome {
    readonly id: string;
    readonly status: DataFixRowStatus;
    readonly verification?: 'asPlanned' | 'notAsPlanned' | 'unverified';
    readonly revertible?: boolean;
    readonly diagnostic?: DataFixDiagnostic;
    readonly etag?: string;
    readonly stored?: DataFixValues;
    readonly httpStatus?: number;
    readonly code?: string;
    readonly message?: string;
}
interface DataFixResult {
    readonly planId: string;
    readonly complete: boolean;
    readonly counts: Readonly<Record<DataFixRowStatus, number>>;
    readonly verification: Readonly<Record<'asPlanned' | 'notAsPlanned' | 'unverified', number>>;
    readonly outcomes: ReadonlyArray<DataFixRowOutcome>;
    readonly remaining: DataFixPlan | null;
    readonly revert: DataFixPlan | null;
    readonly throttle: {
        readonly waits: number;
        readonly waitedMs: number;
    };
    readonly stoppedBy?: {
        readonly code: string;
        readonly httpStatus?: number;
        readonly message: string;
    };
}
interface DataFixColumnIssue {
    readonly column: string;
    readonly reason: 'notFound' | 'primaryKey' | 'metadataIncomplete' | 'secured' | 'notReadable' | 'readOnly' | 'unsupportedType' | 'invalidValue' | 'invalidLookupTarget' | 'changesWithCurrency';
}
type PromotionJson = null | boolean | number | string | ReadonlyArray<PromotionJson> | {
    readonly [key: string]: PromotionJson;
};
type PromotionIdentity = {
    kind: 'solution' | 'publisher' | 'app' | 'sitemap';
    uniqueName: string;
} | {
    kind: 'table';
    logicalName: string;
} | {
    kind: 'column';
    table: string;
    logicalName: string;
} | {
    kind: 'relationship' | 'globalChoice';
    schemaName: string;
} | {
    kind: 'key';
    table: string;
    schemaName: string;
} | {
    kind: 'webResource';
    name: string;
} | {
    kind: 'pcf';
    namespace: string;
    constructor: string;
    version: string;
} | {
    kind: 'environmentVariable';
    schemaName: string;
} | {
    kind: 'connectionReference';
    logicalName: string;
} | {
    kind: 'settingDefinition';
    uniqueName: string;
} | {
    kind: 'appSetting';
    appUniqueName: string;
    settingUniqueName: string;
} | {
    kind: 'customApi';
    uniqueName: string;
} | {
    kind: 'apiParameter';
    apiUniqueName: string;
    uniqueName: string;
    direction: 'request' | 'response';
} | {
    kind: 'role';
    identity: {
        scheme: 'template';
        templateId: string;
    } | {
        scheme: 'package';
        packageRoleId: string;
    };
    businessUnit: 'root';
} | {
    kind: 'form' | 'view' | 'chart' | 'dashboard';
    packageId: string;
    table: string | null;
} | {
    kind: 'cloudFlow' | 'bpf' | 'classicWorkflow' | 'businessRule' | 'genPage' | 'fieldSecurityProfile' | 'duplicateRule' | 'pluginAssembly' | 'pluginType' | 'pluginStep' | 'canvasApp' | 'offlineProfile';
    packageId: string;
} | {
    kind: 'modernCommand';
    packageId: string;
    appUniqueName: string;
} | {
    kind: 'appSearch';
    packageId: string;
    appUniqueName: string;
} | {
    kind: 'tableSearch' | 'quickFind' | 'commandBar';
    table: string;
} | {
    kind: 'unsupportedComponent';
    componentType: number;
    packageId: string | null;
};
interface PromotionEnvironment {
    organizationId: string;
    tenantId: string;
    instanceUrl: string;
    actorId: string;
}
interface PromotionCodec {
    inflateRaw(input: Uint8Array, maxOutputBytes: number): Uint8Array | Promise<Uint8Array>;
    sha256(input: Uint8Array): string | Promise<string>;
}
interface PromotionLimits {
    maxCompressedBytes?: number;
    maxExpandedBytes?: number;
    maxEntries?: number;
    maxComponents?: number;
    maxGetAttempts?: number;
    maxLayerPagesPerComponent?: number;
    maxPlanMs?: number;
}
type PromotionRequirement = {
    id: string;
    kind: 'organizationSetting';
    settingUniqueName: string;
    expectedValue: string;
    requiredBefore: 'import' | 'completion';
} | {
    id: string;
    kind: 'roleAssignment';
    role: Extract<PromotionIdentity, {
        kind: 'role';
    }>;
    principal: {
        kind: 'user';
        aadObjectId: string;
    } | {
        kind: 'groupTeam';
        aadGroupObjectId: string;
    } | {
        kind: 'targetTeam';
        teamId: string;
    };
    requiredBefore: 'completion';
} | {
    id: string;
    kind: 'manual';
    desiredState: string;
    requiredBefore: 'import' | 'completion';
};
interface PlanPromotionInput {
    packageBase64: string;
    appUniqueName: string;
    mode?: 'managed' | 'unmanaged';
    values: ReadonlyArray<{
        schemaName: string;
        value: string;
    }>;
    connections: ReadonlyArray<{
        logicalName: string;
        connectionId: string;
    }>;
    settingOverrides?: ReadonlyArray<{
        settingUniqueName: string;
        value: string;
    }>;
    requirements: ReadonlyArray<PromotionRequirement>;
    overwriteUnmanagedCustomizations: boolean;
    publishWorkflows: boolean;
    acknowledgeNonAtomicImport?: boolean;
    publishApp?: boolean;
    codec: PromotionCodec;
    limits?: PromotionLimits;
}
interface PromotionIntent {
    appUniqueName: string;
    mode: 'managed' | 'unmanaged';
    values: ReadonlyArray<{
        schemaName: string;
        value: string;
    }>;
    connections: ReadonlyArray<{
        logicalName: string;
        connectionId: string;
    }>;
    settingOverrides: ReadonlyArray<{
        settingUniqueName: string;
        value: string;
    }>;
    requirements: ReadonlyArray<PromotionRequirement>;
    overwriteUnmanagedCustomizations: boolean;
    publishWorkflows: boolean;
    acknowledgeNonAtomicImport: boolean;
    publishApp: boolean;
}
type PromotionState = {
    state: 'absent';
} | {
    state: 'present';
    projectionVersion: string;
    contentDigest: string;
    layerDigest: string | null;
    versions: ReadonlyArray<{
        entitySet: string;
        id: string;
        etag: string;
    }>;
} | {
    state: 'unreadable';
    reasonCode: PromotionErrorCode;
};
interface PromotionObservation {
    id: string;
    subject: PromotionIdentity;
    purpose: 'affected' | 'dependency' | 'publication' | 'requirement';
    image: PromotionState;
}
interface PromotionCheck {
    id: string;
    coverageId: string;
    subject: PromotionIdentity | {
        kind: 'requirement';
        requirementId: string;
    };
    aspect: 'presence' | 'definition' | 'references' | 'bytes' | 'privileges' | 'activation' | 'publication' | 'assignment' | 'setting' | 'manual';
    expected: PromotionJson;
    required: boolean;
    verifierVersion: string;
}
interface PromotionCoverage {
    id: string;
    coverageId: string;
    subject: PromotionIdentity | {
        kind: 'requirement';
        requirementId: string;
    };
    relevance: 'namedApp' | 'dependency' | 'packageExtra' | 'callerRequirement';
    delivery: 'solution' | 'parameter' | 'targetStep' | 'existingTarget' | 'manual' | 'refused';
    required: boolean;
    checks: ReadonlyArray<string>;
    complete: boolean;
}
type PromotionStep = {
    id: string;
    kind: 'writeAppSetting';
    appUniqueName: string;
    settingUniqueName: string;
    value: string;
    observationId: string;
    guard: 'setting-published-token-bracket-v1';
    required: true;
    checkIds: ReadonlyArray<string>;
} | {
    id: string;
    kind: 'publishApp';
    appUniqueName: string;
    footprintObservationId: string;
    required: true;
    checkIds: ReadonlyArray<string>;
} | {
    id: string;
    kind: 'manual';
    requirementId: string;
    required: true;
    checkIds: ReadonlyArray<string>;
};
interface PromotionPlan {
    schemaVersion: 1;
    planId: string;
    planDigest: string;
    source: PromotionEnvironment;
    target: PromotionEnvironment;
    package: {
        sha256: string;
        solutionUniqueName: string;
        version: string;
        managed: boolean;
        publisherUniqueName: string;
        publisherPrefix: string;
        projectionVersion: string;
    };
    intent: PromotionIntent;
    limits: Required<PromotionLimits>;
    importKind: 'install' | 'update' | 'undetermined';
    observations: ReadonlyArray<PromotionObservation>;
    coverage: ReadonlyArray<PromotionCoverage>;
    checks: ReadonlyArray<PromotionCheck>;
    steps: ReadonlyArray<PromotionStep>;
    outcome: 'ready' | 'refused' | 'unknown';
    problems: ReadonlyArray<PromotionProblem>;
    reads: {
        getAttempts: number;
        layerLookups: number;
        layerPages: number;
        components: number;
        elapsedMs: number;
        complete: boolean;
    };
}
type PromotionPhase = 'preflight' | 'stage' | 'import' | 'steps' | 'verify' | 'cleanup' | 'complete';
interface PromotionCheckResult {
    checkId: string;
    state: 'matched' | 'mismatched' | 'unreadable' | 'manualPending';
    evidence: 'targetRead' | 'attemptTrace' | 'notAvailable';
    observedDigest?: string;
    problem?: PromotionProblem;
}
interface PromotionReceipt {
    schemaVersion: 1;
    attemptId: string;
    planId: string;
    planDigest: string;
    packageSha256: string;
    targetOrganizationId: string;
    targetTenantId: string;
    phase: PromotionPhase;
    stage: {
        state: 'notStarted' | 'submitting' | 'passed' | 'failed' | 'unknown';
        uploadId?: string;
    };
    import: {
        state: 'notSubmitted' | 'submitting' | 'running' | 'succeeded' | 'failed' | 'unknown';
        importJobId?: string;
        asyncOperationId?: string;
        stateCode?: number;
        statusCode?: number;
        dispatchEvidence?: {
            schemaVersion: 1;
            importRequestCount: number;
            publishWorkflows: boolean;
            activationRequestCount: number;
        };
    };
    steps: ReadonlyArray<{
        stepId: string;
        state: 'notStarted' | 'submitting' | 'verified' | 'failedNotApplied' | 'unknown' | 'manualPending';
        expectedBefore: ReadonlyArray<PromotionObservation>;
        observedAfter?: ReadonlyArray<PromotionObservation>;
    }>;
    verification: ReadonlyArray<PromotionCheckResult>;
    effects: 'noneVerified' | 'partialKnown' | 'completeVerified' | 'unknown';
    cleanup: {
        state: 'notStarted' | 'complete' | 'dispatched' | 'failed' | 'deferred';
        remainingUploadId?: string;
    };
}
interface PromotionJournalRecord {
    revision: number;
    reservation: 'held' | 'released';
    plan: PromotionPlan;
    receipt: PromotionReceipt;
}
interface PromotionJournal {
    begin(targetOrganizationId: string, initial: PromotionJournalRecord): Promise<{
        acquired: true;
    } | {
        acquired: false;
        activeAttemptId: string;
    }>;
    read(attemptId: string): Promise<PromotionJournalRecord | undefined>;
    replace(attemptId: string, expectedRevision: number, next: PromotionJournalRecord): Promise<boolean>;
    release(targetOrganizationId: string, attemptId: string, expectedRevision: number): Promise<boolean>;
}
interface PromotionApplyOptions {
    codec: PromotionCodec;
    journal: PromotionJournal;
    resumeAttemptId?: string;
    retryKnownUnappliedStepIds?: ReadonlyArray<string>;
    pollTimeoutMs?: number;
    onReceipt?: (receipt: PromotionReceipt) => void | Promise<void>;
}
interface PromotionProblem {
    code: PromotionErrorCode;
    phase: PromotionPhase;
    blocking: boolean;
    message: string;
    subject?: PromotionIdentity;
    stepId?: string;
    httpStatus?: number;
    platformCode?: string;
}
interface PromotionError$1 extends Error {
    readonly code: PromotionErrorCode;
    readonly problem: PromotionProblem;
}
interface PromotionResult {
    status: 'applied' | 'partial' | 'failed' | 'unknown';
    receipt: PromotionReceipt;
    problems: ReadonlyArray<PromotionProblem>;
}
type PromotionErrorCode = 'INVALID_ARGUMENT' | 'PROMOTION_CODEC_REQUIRED' | 'PROMOTION_JOURNAL_REQUIRED' | 'PROMOTION_JOURNAL_FAILED' | 'PROMOTION_PACKAGE_UNREADABLE' | 'PROMOTION_PACKAGE_MODE_MISMATCH' | 'PROMOTION_TARGET_MODE_MISMATCH' | 'PROMOTION_ENVIRONMENT_MISMATCH' | 'PROMOTION_TENANT_MISMATCH' | 'PROMOTION_SAME_ENVIRONMENT' | 'PROMOTION_SOURCE_PACKAGE_MISMATCH' | 'PROMOTION_APP_NOT_IN_PACKAGE' | 'PROMOTION_COVERAGE_GAP' | 'PROMOTION_DEPENDENCY_MISSING' | 'PROMOTION_DEPENDENCY_IDENTITY_UNRESOLVED' | 'PROMOTION_COMPONENT_COLLISION' | 'PROMOTION_DESTRUCTIVE_SCHEMA_CHANGE' | 'PROMOTION_VALUE_REQUIRED' | 'PROMOTION_SECRET_VALUE' | 'PROMOTION_CONNECTION_UNMAPPED' | 'PROMOTION_CONNECTION_NOT_IN_TARGET' | 'PROMOTION_CONNECTION_CONNECTOR_MISMATCH' | 'PROMOTION_SETTING_UNAVAILABLE' | 'PROMOTION_PUBLISH_REQUIRED' | 'PROMOTION_PUBLICATION_SCOPE_UNKNOWN' | 'PROMOTION_NON_ATOMIC_IMPORT_NOT_ACKNOWLEDGED' | 'PROMOTION_READ_BUDGET_EXCEEDED' | 'PROMOTION_VERIFICATION_UNAVAILABLE' | 'PROMOTION_VERSION_REFUSED' | 'PROMOTION_PUBLISHER_MISMATCH' | 'PROMOTION_HOLDING_PRESENT' | 'PROMOTION_UPGRADE_NOT_SUPPORTED' | 'PROMOTION_PLAN_INVALID' | 'PROMOTION_PLAN_STALE' | 'PROMOTION_ATTEMPT_IN_PROGRESS' | 'PROMOTION_RECEIPT_UNVERIFIED' | 'PROMOTION_STAGE_FAILED' | 'PROMOTION_STAGE_UNKNOWN' | 'PROMOTION_IMPORT_FAILED' | 'PROMOTION_IMPORT_UNKNOWN' | 'PROMOTION_STEP_FAILED' | 'PROMOTION_VERIFICATION_FAILED' | 'PROMOTION_CLEANUP_FAILED';
declare class SdkError extends Error {
    code: string;
    readonly diagnosticMessage?: string;
    constructor(code: string, message: string);
}
interface PartialWriteTokens {
    memberEtags?: Record<string, string | null>;
    siblingEtags?: Record<string, string | null>;
}
declare function withPartialTokens<E>(error: E, tokens: PartialWriteTokens): E;
declare function readPartialTokens(error: unknown): PartialWriteTokens | undefined;
declare function withPartialEnrichment<E>(error: E, partial: DeferredDefaultViewEnrichment): E;
declare function readPartialEnrichment(error: unknown): DeferredDefaultViewEnrichment | undefined;
declare function withCleanupWarnings<E>(error: E, warnings: ReadonlyArray<string>): E;
declare function readCleanupWarnings(error: unknown): string[] | undefined;
declare class ArtifactNotFoundError extends SdkError {
    type: string;
    id: string;
    constructor(type: string, id: string);
}
declare class PathNotFoundError extends SdkError {
    type: string;
    id: string;
    pointer: string;
    constructor(type: string, id: string, pointer: string);
}
declare class ValidationError extends SdkError {
    type: string;
    id: string;
    readonly issues: ValidationIssue[];
    readonly pointer: string;
    readonly rule: string;
    constructor(type: string, id: string, issues: ValidationIssue[]);
    constructor(type: string, id: string, pointer: string, rule: string);
}
declare class InvalidArgumentError extends SdkError {
    constructor(message: string);
}
declare class StaleArtifactError extends SdkError {
    type: string;
    id: string;
    pointer: string;
    reason: 'revalidated' | 'pushed';
    constructor(type: string, id: string, pointer: string, reason?: 'revalidated' | 'pushed');
}
declare class LocalEditsWouldBeLostError extends SdkError {
    type: string;
    id: string;
    localEtag: string | null;
    serverEtag: string | null;
    constructor(type: string, id: string, localEtag: string | null, serverEtag: string | null);
}
declare class VersionConflictError extends SdkError {
    type: string;
    id: string;
    localEtag: string | null;
    serverEtag: string | null;
    detail?: string | undefined;
    constructor(type: string, id: string, localEtag: string | null, serverEtag: string | null, detail?: string | undefined);
}
declare class ConnectionError extends SdkError {
    url: string;
    statusCode: number;
    readonly cause?: unknown;
    constructor(url: string, statusCode: number, message: string, cause?: unknown);
}
declare class WebResourceUnverifiedError extends SdkError {
    id: string;
    webResourceName: string | undefined;
    constructor(id: string, webResourceName: string | undefined, message: string);
}
declare function attachCause<E>(error: E, cause: unknown): E;
declare class WorkspaceNotInitializedError extends SdkError {
    workspacePath: string;
    constructor(workspacePath: string);
}
declare class WorkspaceOrgMismatchError extends SdkError {
    workspaceInstanceUrl: string;
    instanceUrl: string;
    constructor(workspaceInstanceUrl: string, instanceUrl: string);
}
declare class NotImplementedError extends SdkError {
    operation: string;
    constructor(operation: string, detail?: string);
}
declare class JsonPointerError extends SdkError {
    pointer: string;
    constructor(pointer: string, message: string);
}
declare class AmbiguousArtifactError extends SdkError {
    kind: string;
    identity: string;
    matchCount: number;
    constructor(kind: string, identity: string, matchCount: number);
}
declare class PathTraversalError extends SdkError {
    target: string;
    root: string;
    constructor(target: string, root: string);
}
declare class IncompatibleWorkspaceError extends SdkError {
    workspaceVersion: number;
    supportedVersion: number;
    constructor(workspaceVersion: number, supportedVersion: number);
}
type AppThemeErrorCode = 'APP_THEME_UNAVAILABLE' | 'APP_THEME_LOGO_INVALID' | 'APP_THEME_NAME_TAKEN' | 'APP_THEME_NOT_SAVED' | 'APP_THEME_NOT_IN_SOLUTION' | 'APP_THEME_PUBLISH_FAILED' | 'APP_THEME_PUBLISH_BLOCKED' | 'APP_THEME_NOT_RESOLVED';
declare class AppThemeError extends SdkError {
    appId: string;
    webResourceName?: string | undefined;
    constructor(code: AppThemeErrorCode, appId: string, message: string, webResourceName?: string | undefined);
}
interface ArtifactDependent {
    table: string;
    id: string;
    componentType?: number;
}
declare class ArtifactInUseError extends SdkError {
    type: string;
    id: string;
    dependents?: ArtifactDependent[] | undefined;
    constructor(type: string, id: string, message: string, dependents?: ArtifactDependent[] | undefined);
}
declare const INSPECTION_NOT_SUPPORTED_CODE = "INSPECTION_NOT_SUPPORTED";
declare const INSPECTION_UNREADABLE_CODE = "INSPECTION_UNREADABLE";
declare const COMMAND_IMMUTABLE_COLUMN_CHANGED_CODE = "COMMAND_IMMUTABLE_COLUMN_CHANGED";
declare const COMMAND_CHILD_LOCATION_MISMATCH_CODE = "COMMAND_CHILD_LOCATION_MISMATCH";
declare class InspectionUnreadableError extends SdkError {
    type: string;
    id: string;
    statusCode: number | undefined;
    constructor(type: string, id: string, statusCode: number | undefined, detail: string);
}
declare class TableSearchNotAllowedError extends SdkError {
    entityLogicalName: string;
    constructor(entityLogicalName: string);
}
declare class DateTimeBehaviorMissingError extends SdkError {
    readonly table: string;
    readonly columns: ReadonlyArray<string>;
    constructor(table: string, columns: ReadonlyArray<string>);
}
declare class DataFixError extends SdkError {
    readonly httpStatus?: number | undefined;
    readonly path?: string | undefined;
    readonly maxRows?: number | undefined;
    constructor(code: string, message: string, httpStatus?: number | undefined, path?: string | undefined, maxRows?: number | undefined);
}
declare class DataFixColumnsInvalidError extends DataFixError {
    readonly issues: ReadonlyArray<DataFixColumnIssue>;
    constructor(issues: ReadonlyArray<DataFixColumnIssue>);
}
declare class UpsertOutcomeUnknownError extends SdkError {
    entityLogicalName: string;
    key: UpsertKey;
    statusCode: number;
    serverCode: string | undefined;
    readonly cause?: unknown;
    constructor(entityLogicalName: string, key: UpsertKey, statusCode: number, serverCode: string | undefined, message: string, cause: ConnectionError);
}
declare class PromotionError extends SdkError implements PromotionError$1 {
    readonly problem: PromotionProblem;
    readonly code: PromotionErrorCode;
    constructor(problem: PromotionProblem);
}
interface TranslationExport {
    readonly base64: string;
}
interface ScopePublicationRequest {
    readonly tables?: ReadonlyArray<string>;
    readonly app?: string;
}
interface ScopePublication {
    readonly tables: ReadonlyArray<string>;
    readonly app?: string;
    readonly blastRadiusWarning?: 'ENTITY_ENVELOPE_ALSO_SHIPS_UNRELATED_UNPUBLISHED_CHANGES';
}
interface ScopePublicationPart {
    readonly envelope: 'entities' | 'appmodules';
    readonly targets: ReadonlyArray<string>;
    readonly outcome: 'published' | 'withheld' | 'failed' | 'notSent';
    readonly code?: string;
    readonly status?: number;
}
interface ScopePublicationEvidence {
    readonly tables: ReadonlyArray<string>;
    readonly app?: string;
    readonly parts: ReadonlyArray<ScopePublicationPart>;
}
interface SolutionsApiExtensions {
    readonly exportTranslations: (solutionUniqueName: string) => Promise<TranslationExport>;
    readonly publishScope: (scope: ScopePublicationRequest) => Promise<ScopePublication>;
}
declare class PublishScopeIncompleteError extends SdkError {
    readonly publication: ScopePublicationEvidence;
    constructor(message: string, publication: ScopePublicationEvidence);
}
type ManifestBatchOperation = 'fetchSolution' | 'pushAll' | 'publishArtifacts' | 'enrichDefaultViews';
declare class WorkspaceManifestNotRecordedError extends SdkError {
    readonly operation: ManifestBatchOperation;
    readonly partialResults: FetchSolutionResult | PushResult[] | PublishResult[];
    readonly manifestError: unknown;
    readonly primaryError?: unknown | undefined;
    constructor(operation: ManifestBatchOperation, partialResults: FetchSolutionResult | PushResult[] | PublishResult[], manifestError: unknown, primaryError?: unknown | undefined);
}
type OperationStopPhase = 'send' | 'wait';
declare class SdkOperationStoppedError extends SdkError {
    readonly phase: OperationStopPhase;
    readonly nextRequest: 'notSent';
    constructor(phase: OperationStopPhase);
}
declare class ConnectionDisposedError extends SdkOperationStoppedError {
    constructor(phase: OperationStopPhase);
}
declare function readRecordWriteOutcome(error: unknown): RecordWriteOutcome | undefined;
declare function readSchemaWriteOutcome(error: unknown): SchemaWriteOutcome | undefined;
declare function readRemoteDeleteOutcome(error: unknown): RemoteDeleteOutcome | undefined;
interface ChangeSetPartOutcome {
    readonly index: number;
    readonly response?: HttpResponse;
    readonly error?: SdkError;
}
declare class ChangeSetError extends SdkError {
    readonly statusCode: number;
    readonly parts: ReadonlyArray<ChangeSetPartOutcome>;
    readonly response: HttpResponse | undefined;
    readonly outcome: 'rejected' | 'unknown';
    constructor(code: 'CHANGE_SET_REJECTED' | 'CHANGE_SET_OUTCOME_UNKNOWN', message: string, statusCode: number, parts: ReadonlyArray<ChangeSetPartOutcome>, response?: HttpResponse);
}
type SafeErrorPhase = 'preflight' | 'stage' | 'import' | 'steps' | 'verify' | 'cleanup' | 'complete' | 'admission' | 'send' | 'wait' | 'persistence';
interface SafeError {
    readonly code: string;
    readonly message: string;
    readonly statusCode?: number;
    readonly phase?: SafeErrorPhase;
    readonly recoverable?: boolean;
    readonly transient?: boolean;
    readonly unknown?: boolean;
}
declare function toSafeError(value: unknown): SafeError;
interface CollectionReadMeter {
    reservePage(): void;
    requireItemsCapacity(count: number): void;
    acceptItems(count: number): void;
    throwIfExhausted(): void;
    exhaust(): void;
}
declare function projectConnectorOperations(swagger: unknown): ConnectorOperations;
declare function projectConnectorOperationSchema(swagger: unknown, operationId: string, meter?: CollectionReadMeter): ConnectorOperationSchema;
declare function readDashboardRow(row: DashboardRow, languageCode: number): DashboardArtifact;
declare function writeDashboardRow(artifact: DashboardArtifact, languageCode: number): DashboardRow;
declare function defaultDashboard(definition: Partial<DashboardArtifact>, languageCode: number): DashboardArtifact;
interface DataverseReadConfiguration {
    readonly readConcurrency?: number;
    readonly languageCode?: number;
}
interface ReadOnlyConnectionObservation {
    readonly attemptedWrite: boolean;
    readonly refusedWrites: ReadonlyArray<{
        readonly method: string;
        readonly url: string;
    }>;
}
interface ReadOnlyConnection {
    readonly connection: DataverseConnection;
    readonly observation: ReadOnlyConnectionObservation;
}
declare function createDataverseConnection(binding: DataverseConnectionBinding): DataverseConnection;
declare function withSolution(connection: DataverseConnection, solutionUniqueName: string): DataverseConnection;
declare function withoutSolution(connection: DataverseConnection): DataverseConnection;
declare function withReadConfiguration(connection: DataverseConnection, configuration: DataverseReadConfiguration): DataverseConnection;
declare function withTransport(connection: DataverseConnection, wrap: (transport: HttpClient) => HttpClient): DataverseConnection;
declare function readOnlyConnection(connection: DataverseConnection): ReadOnlyConnection;
declare function sendRequest(connection: DataverseConnection, request: DataverseRequest): Promise<HttpResponse>;
declare function sendChangeSet(connection: DataverseConnection, operations: ReadonlyArray<DataverseChangeSetOperation>): Promise<HttpResponse[]>;
declare function getEntitySetName(connection: DataverseConnection, logicalName: string): Promise<string>;
declare function disposeConnection(connection: DataverseConnection): void;
interface AppSettingsApi {
    getAppSettings(appId: string): Promise<AppSettingRow[]>;
    setAppSetting(appId: string, uniqueName: string, value: string): Promise<AppSettingWriteOutcome>;
    setHeaderAndNavigationRefresh(appId: string, enabled: boolean): Promise<AppSettingWriteOutcome>;
    retrieveSetting(name: string, opts?: SettingScope): Promise<SettingValue>;
    saveSettingValue(name: string, value: string, opts?: SettingScope): Promise<void>;
    getAiReadiness(opts?: SettingScope): Promise<AiReadiness>;
    setAppAiFeatures(appUniqueName: string, flags: AppAiFlags, opts?: SetAppAiFeaturesOptions): Promise<SetAppAiFeaturesResult>;
    configureRowSummary(spec: PromptSpec, opts?: SettingScope): Promise<{
        modelId: string;
        aiSkillConfigId: string;
    }>;
    removeRowSummary(args: {
        entityLogicalName: string;
    }): Promise<RemoveRowSummaryResult>;
    getAppTheme(appId: string): Promise<AppThemeInfo>;
}
interface ConnectivityClients {
    readonly powerAppsServiceClient?: HttpClient;
    readonly powerPlatformApiClient?: HttpClient;
    readonly connectorRuntimeClient?: HttpClient;
}
interface ConnectivityApi {
    listConnections(): Promise<ConnectionInfo[]>;
    listConnectorOperations(connector: string): Promise<ConnectorOperations>;
    getConnectorOperationSchema(connector: string, operationId: string): Promise<ConnectorOperationSchema>;
    listConnectorTables(connector: string, connectionId: string, dataset?: string | null): Promise<ConnectorTables>;
    getConnectorTableSchema(connector: string, connectionId: string, dataset: string | null, table: string): Promise<ConnectorTableSchema>;
}
type ReadResourceResponseKind = 'json' | 'text' | 'bytes';
type ReadResourcePlane = 'published' | 'unpublished';
type ReadResourcePaging = {
    readonly mode: 'page';
} | {
    readonly mode: 'all';
    readonly maxPages: number;
    readonly maxItems: number;
};
interface ReadResourceRequest<K extends ReadResourceResponseKind = ReadResourceResponseKind> {
    readonly path: string;
    readonly response: K;
    readonly plane?: ReadResourcePlane;
    readonly headers?: Readonly<Record<string, string>>;
    readonly paging?: ReadResourcePaging;
}
interface ReadResourcePagingEvidence {
    readonly complete: boolean;
    readonly pagesRead: number;
    readonly nextLink?: string;
}
interface JsonResourceRead {
    readonly kind: 'json';
    readonly status: number;
    readonly body: Readonly<Record<string, unknown>>;
    readonly paging: ReadResourcePagingEvidence;
    readonly etag?: string;
}
interface TextResourceRead {
    readonly kind: 'text';
    readonly status: number;
    readonly body: string;
    readonly paging: ReadResourcePagingEvidence;
    readonly etag?: string;
}
interface BytesResourceRead {
    readonly kind: 'bytes';
    readonly status: number;
    readonly body: Uint8Array;
    readonly paging: ReadResourcePagingEvidence;
    readonly etag?: string;
}
type ResourceRead = JsonResourceRead | TextResourceRead | BytesResourceRead;
type ResourceReadOf<K extends ReadResourceResponseKind> = Extract<ResourceRead, {
    readonly kind: K;
}>;
type ReadResourceFailureReason = 'status' | 'partial' | 'body' | 'collection' | 'row' | 'count' | 'nextLink' | 'maxPages' | 'maxItems' | 'repeatedLink';
interface ColumnTraits {
    readonly table: {
        readonly logicalName: string;
        readonly metadataId: string;
    };
    readonly column: {
        readonly logicalName: string;
        readonly schemaName: string;
        readonly metadataId: string;
        readonly attributeType: string;
    };
    readonly requiredLevel: string;
    readonly validForCreate: boolean;
    readonly validForUpdate: boolean;
    readonly validForRead: boolean;
}
interface CallerIdentity {
    readonly userId: string;
    readonly businessUnitId: string;
    readonly organizationId: string;
}
interface DiscoveryApiExtensions {
    readResource<K extends ReadResourceResponseKind>(request: ReadResourceRequest<K>): Promise<ResourceReadOf<K>>;
    getColumnTraits(table: string, column: string): Promise<ColumnTraits>;
    getCallerIdentity(): Promise<CallerIdentity>;
}
interface DiscoveryApi extends DiscoveryApiExtensions {
    findTables(query?: string, options?: FindTablesOptions): Promise<TableSummary[]>;
    getEnvironmentLanguages(): Promise<EnvironmentLanguages>;
    findColumns(entityLogicalName: string, query?: string, options?: {
        top?: number;
    }): Promise<ColumnSummary[]>;
    resolveArtifact(kind: ArtifactKind, identity: ArtifactIdentity): Promise<ResolvedArtifact[]>;
    findArtifact(kind: FindableKind, identity: ArtifactIdentity): Promise<string | null>;
    getSearchSettings(options?: GetSearchSettingsOptions): Promise<SearchSettings>;
}
interface InspectionApiOptions {
    readonly languageCode?: number;
    readonly collectionLimits?: CollectionReadLimits;
}
interface InspectionApi {
    inspectArtifact(type: 'command', id: string, options?: CommandInspectOptions): Promise<CommandInspection>;
    inspectArtifact(type: 'dashboard', id: string, options?: DashboardInspectOptions): Promise<DashboardInspection>;
}
interface RecordsApi {
    createRecord(entityLogicalName: string, data: RecordData, options: CreateRecordOptions): Promise<RecordCreated>;
    createRecord(entityLogicalName: string, data: RecordData): Promise<CreateRecordResult>;
    createRecordsBulk(entityLogicalName: string, rows: RecordData[], options: CreateRecordsBulkOptions): Promise<RecordsCreated>;
    createRecordsBulk(entityLogicalName: string, rows: RecordData[]): Promise<string[]>;
    updateRecord(entityLogicalName: string, id: string, data: RecordData): Promise<void>;
    upsertRecord(entityLogicalName: string, key: UpsertKey, data: RecordData, options?: UpsertRecordOptions): Promise<UpsertRecordResult>;
    deleteRecord(entityLogicalName: string, id: string): Promise<void>;
    getRecord(entityLogicalName: string, id: string, select?: string[]): Promise<RecordData>;
    queryRecords(entityLogicalName: string, options?: QueryRecordsOptions): Promise<RecordQueryResult>;
    seedRecordGraph(groups: SeedEntityGroup[], options: SeedRecordGraphOptions & Required<Pick<SeedRecordGraphOptions, 'clientIds'>>): Promise<{
        createdIds: Record<string, string[]>;
    } & SeedRecordGraphOutcomes>;
    seedRecordGraph(groups: SeedEntityGroup[], options?: SeedRecordGraphOptions): Promise<{
        createdIds: Record<string, string[]>;
    }>;
    associateRecords(entityLogicalName: string, id: string, options: AssociateOptions): Promise<void>;
    disassociateRecords(entityLogicalName: string, id: string, relationshipName: string, targetId: string): Promise<void>;
    planDataFix(request: DataFixRequest): Promise<DataFixPlan>;
    applyDataFix(plan: DataFixPlan, options?: ApplyDataFixOptions): Promise<DataFixResult>;
}
interface ColumnIdentity {
    readonly tableId: string;
    readonly columnId: string;
    readonly entityLogicalName: string;
    readonly columnLogicalName: string;
}
interface UpdateColumnByIdentityOptions {
    readonly maxLength: number;
}
interface SchemaApiExtensions {
}
type SchemaLanguageCode = number | 'base';
interface LanguageOption {
    languageCode?: SchemaLanguageCode;
}
interface CreateColumnOptions extends Omit<CreateColumnOptions$1, 'languageCode'>, LanguageOption {
}
interface CreateTableOptions extends Omit<CreateTableOptions$1, 'languageCode' | 'columns'>, LanguageOption {
    columns?: CreateColumnOptions[];
}
interface UpdateColumnOptions extends Omit<UpdateColumnOptions$1, 'languageCode'>, LanguageOption {
}
interface CustomerColumnOptions extends Omit<CustomerColumnOptions$1, 'languageCode'>, LanguageOption {
}
interface InsertStatusValueOptions extends Omit<InsertStatusValueOptions$1, 'languageCode'>, LanguageOption {
}
interface UpdateTableOptions extends Omit<UpdateTableOptions$1, 'languageCode'>, LanguageOption {
}
interface CreateAlternateKeyOptions extends Omit<CreateAlternateKeyOptions$1, 'languageCode'>, LanguageOption {
}
interface CreateRelationshipOptions extends Omit<CreateRelationshipOptions$1, 'languageCode'>, LanguageOption {
}
interface CreateGlobalOptionSetOptions extends Omit<CreateGlobalOptionSetOptions$1, 'languageCode'>, LanguageOption {
}
interface UpdateColumnOperation {
    (entityLogicalName: string, columnLogicalName: string, options: UpdateColumnOptions): Promise<void>;
    (column: ColumnIdentity, options: UpdateColumnByIdentityOptions): Promise<void>;
}
interface SchemaApi extends SchemaApiExtensions {
    readonly updateColumn: UpdateColumnOperation;
    createTable(options: CreateTableOptions): Promise<TableCreated>;
    createColumn(entityLogicalName: string, options: CreateColumnOptions): Promise<ColumnCreated>;
    createColumns(entityLogicalName: string, columns: CreateColumnOptions[]): Promise<SchemaWriteDone>;
    deleteColumn(entityLogicalName: string, columnLogicalName: string): Promise<SchemaWriteDone>;
    setColumnVisualization(entityLogicalName: string, columnLogicalName: string, visualization: ColumnVisualizationType): Promise<void>;
    getColumnVisualization(entityLogicalName: string, columnLogicalName: string): Promise<ColumnVisualizationType>;
    createCustomerColumn(entityLogicalName: string, options: CustomerColumnOptions): Promise<ColumnCreated>;
    insertStatusValue(entityLogicalName: string, options: InsertStatusValueOptions): Promise<number>;
    updateTable(entityLogicalName: string, options: UpdateTableOptions): Promise<void>;
    setEntityIcon(entityLogicalName: string, icons: {
        vector?: string;
        small?: string;
        medium?: string;
        large?: string;
        publish?: boolean;
    }): Promise<void>;
    createAlternateKey(entityLogicalName: string, options: CreateAlternateKeyOptions): Promise<CreateAlternateKeyResult>;
    deleteAlternateKey(entityLogicalName: string, keySchemaName: string): Promise<void>;
    createRelationship(options: CreateRelationshipOptions): Promise<RelationshipCreated>;
    deleteRelationship(schemaName: string): Promise<SchemaWriteDone>;
    createGlobalOptionSet(options: CreateGlobalOptionSetOptions): Promise<GlobalOptionSetCreated>;
    deleteGlobalOptionSet(name: string): Promise<SchemaWriteDone>;
    deleteTable(entityLogicalName: string): Promise<SchemaWriteDone>;
}
interface SecurityApi {
    createSecurityRole(options: CreateRoleOptions): Promise<RoleResult>;
    createPersonaRole(spec: PersonaRoleSpec): Promise<RoleResult>;
    deleteSecurityRole(roleId: string): Promise<void>;
    addEntityPrivilegesToRole(roleId: string, privileges: ReadonlyArray<EntityPrivilege>): Promise<AppliedPrivilege[]>;
    getEntityPrivileges(entityLogicalName: string): Promise<EntityPrivilegeInfo[]>;
}
interface SolutionsApi extends SolutionsApiExtensions {
    getSolution(solutionUniqueNameOrId: string): Promise<SolutionInfo>;
    createPublisher(options: CreatePublisherOptions): Promise<CreatePublisherResult>;
    createSolution(options: CreateSolutionOptions): Promise<CreateSolutionResult>;
    setSolutionVersion(solutionId: string, version: string): Promise<void>;
    addSolutionComponent(options: AddSolutionComponentOptions): Promise<void>;
    removeSolutionComponent(componentId: string, componentType: number, solutionUniqueName: string): Promise<void>;
    exportSolution(options: ExportSolutionOptions): Promise<ExportSolutionResult>;
    importSolution(options: ImportSolutionOptions): Promise<ImportSolutionResult>;
    getDeploymentSettingsTemplate(options: DeploymentSettingsTemplateOptions): Promise<DeploymentSettingsTemplate>;
    deleteSolution(solutionId: string): Promise<void>;
}
interface WebResourcesApi {
    createWebResource(options: CreateWebResourceOptions): Promise<CreateWebResourceResult>;
    updateWebResource(id: string, options: UpdateWebResourceOptions): Promise<void>;
    getWebResource(id: string): Promise<RecordData>;
    deleteWebResource(id: string): Promise<void>;
}
declare function createDiscoveryApi(connection: DataverseConnection, options?: CollectionReadOptions): DiscoveryApi;
declare function createSchemaApi(connection: DataverseConnection, options?: CollectionReadOptions): SchemaApi;
declare function createRecordsApi(connection: DataverseConnection, options?: CollectionReadOptions): RecordsApi;
declare function createSecurityApi(connection: DataverseConnection, options?: CollectionReadOptions): SecurityApi;
declare function createWebResourcesApi(connection: DataverseConnection, options?: CollectionReadOptions): WebResourcesApi;
declare function createAppSettingsApi(connection: DataverseConnection, options?: CollectionReadOptions): AppSettingsApi;
declare function createSolutionsApi(connection: DataverseConnection, options?: CollectionReadOptions): SolutionsApi;
declare function createConnectivityApi(connection: DataverseConnection, clients?: ConnectivityClients, options?: CollectionReadOptions): ConnectivityApi;
declare function createInspectionApi(connection: DataverseConnection, options?: InspectionApiOptions): InspectionApi;
interface PromotionApiOptions {
    readonly targetConnectivity?: Pick<ConnectivityClients, 'powerAppsServiceClient' | 'powerPlatformApiClient'>;
    readonly collectionLimits?: CollectionReadLimits;
    readonly now?: () => number;
    readonly sleep?: (ms: number) => Promise<void>;
}
interface PromotionApi {
    planPromotion(source: DataverseConnection, input: PlanPromotionInput): Promise<PromotionPlan>;
    promote(plan: PromotionPlan, packageBase64: string, options: PromotionApplyOptions): Promise<PromotionResult>;
}
declare function createPromotionApi(target: DataverseConnection, options?: PromotionApiOptions): PromotionApi;
declare class NodeFileSystemStorage implements WorkspaceStorage {
    private readonly root;
    constructor(root: string);
    getRoot(): string;
    pathFor(key: WorkspaceKey, followTerminal?: boolean): string;
    private realPathThroughNearestAncestor;
    private assertWithinRoot;
    readText(key: WorkspaceKey): Promise<string | null>;
    writeTextAtomic(key: WorkspaceKey, text: string): Promise<void>;
    deleteFile(key: WorkspaceKey): Promise<void>;
    replaceTextIf(key: WorkspaceKey, expected: string, text: string): Promise<boolean>;
    deleteByPrefix(prefix: WorkspaceKey): Promise<void>;
    ensureContainer(prefix: WorkspaceKey): Promise<void>;
    exists(key: WorkspaceKey): Promise<boolean>;
}
declare function createNodeWorkspaceStorage(rootPath: string): WorkspaceStorage;
declare function loadNodeTypeScript(): Promise<GenPageTypeScript>;
export { ARTIFACT_TYPES, type AccessLevel, type ActionNode, type AddElementOptions, type AddPosition, type AddSolutionComponentOptions, type AdoptedPushResult, type AiReadiness, AmbiguousArtifactError, type AppAiFeatureOutcome, type AppAiFeatureValue, type AppAiFlags, type AppArtifact, type AppComponents, type AppHeaderColors, type AppMainFormsOutcome, type AppMainFormsTableOutcome, type AppSettingRow, type AppSettingWriteOutcome, type AppSettingsApi, type AppTheme, type AppThemeBinding, AppThemeError, type AppThemeErrorCode, type AppThemeInfo, type AppThemeLogo, type AppThemePendingReason, type AppThemeRowState, type AppThemeSource, type AppThemeWriteOutcome, type AppliedPrivilege, type ApplyDataFixOptions, type ArtifactByType, type ArtifactDependent, type ArtifactDiff, type ArtifactFilter, type ArtifactIdentity, ArtifactInUseError, type ArtifactInspection, type ArtifactKind, ArtifactNotFoundError, type ArtifactSummary, type ArtifactType, type AssociateOptions, type AttributeChoice, type AttributeMetadata, type AuthoringSession, type AuthoringSessionOptions, type AuthoringSessionView, type BagChild, type BpfAction, type BpfArtifact, type BpfBag, type BpfBranch, type BpfBranchClause, type BpfSecurityRoleGrant, type BpfStage, type BpfStep, type BranchItem, type BusinessRuleActionBase, type BusinessRuleActionType, type BusinessRuleArtifact, type BusinessRuleBag, type BusinessRuleClauseOperator, type BusinessRuleExpressionModel, type BusinessRuleExpressionOperand, type BusinessRuleFieldMetadata, type BusinessRuleLookupValue, type BusinessRuleScope, type BusinessRuleStatus, type BusinessRuleValueBearingAction, type BusinessRuleValueType, type BytesResourceRead, COMMAND_CHILD_LOCATION_MISMATCH_CODE, COMMAND_IMMUTABLE_COLUMN_CHANGED_CODE, type CallerIdentity, ChangeSetError, type ChangeSetPartOutcome, type ChartArtifact, type ChartCategory, type ChartPresentation, type ChartSeries, type ChartSeriesType, type Clause, type CodedPushError, type CollectionReadLimits, type CollectionReadOptions, type ColumnCreated, type ColumnIdentity, type ColumnOption, type ColumnSourceType, type ColumnSummary, type ColumnTraits, type ColumnType, type ColumnVisualizationType, type CommandArtifact, type CommandBag, type CommandBar, type CommandControl, type CommandControlMatch, type CommandControlQuery, type CommandDeleteReceipt, type CommandDiagnosticCode, type CommandFlyoutGroup, type CommandGroup, type CommandInspectOptions, type CommandInspection, type CommandInspectionDiagnostic, type CommandJavaScriptAction, type CommandPlacement, type CommandRemoteDeleted, type CommandRowKind, type CommandRowObservation, type CommandSurface, type ConditionNode, ConnectionDisposedError, ConnectionError, type ConnectionInfo, type ConnectionReferenceArtifact, type ConnectionReferenceSetting, type ConnectivityApi, type ConnectivityClients, type ConnectorOperationParameter, type ConnectorOperationSchema, type ConnectorOperationSummary, type ConnectorOperations, type ConnectorTableColumn, type ConnectorTableSchema, type ConnectorTableSummary, type ConnectorTables, type CreateAlternateKeyOptions, type CreateAlternateKeyResult, type CreateColumnOptions, type CreateColumnResult, type CreateGlobalOptionSetOptions, type CreateGlobalOptionSetResult, type CreatePublisherOptions, type CreatePublisherResult, type CreateRecordOptions, type CreateRecordResult, type CreateRecordsBulkOptions, type CreateRelationshipOptions, type CreateRelationshipResult, type CreateRoleOptions, type CreateSolutionOptions, type CreateSolutionResult, type CreateTableOptions, type CreateTableResult, type CreateWebResourceOptions, type CreateWebResourceResult, type CustomApiArtifact, type CustomApiBinding, type CustomApiDataType, type CustomApiProcessingSteps, type CustomApiRequestParameter, type CustomApiResponseProperty, type CustomerColumnOptions, type DashboardArtifact, type DashboardComponent, type DashboardInspectOptions, type DashboardInspection, type DashboardInspectionReason, type DashboardRow, type DataFixAfterBatch, type DataFixBatch, type DataFixBatchOutcome, type DataFixBeforeBatch, type DataFixByFilter, type DataFixByRows, type DataFixColumn, type DataFixColumnIssue, type DataFixColumnKind, DataFixColumnsInvalidError, type DataFixDiagnostic, DataFixError, type DataFixExcludedRow, type DataFixLookupValue, type DataFixPlan, type DataFixRequest, type DataFixResult, type DataFixRow, type DataFixRowOutcome, type DataFixRowRequest, type DataFixRowStatus, type DataFixSelection, type DataFixTable, type DataFixValue, type DataFixValues, type DataverseChangeSetOperation, type DataverseConnection, type DataverseConnectionBinding, type DataverseHost, type DataverseHostLogData, type DataverseHostLogLevel, type DataverseHostUrl, type DataverseReadConfiguration, type DataverseRequest, type DataverseStopSignal, type DateTimeBehavior, DateTimeBehaviorMissingError, type DeferredDefaultViewEnrichment, type DeleteAppCascadeFailure, type DeleteAppCascadeResult, type DeleteAppCascadeRetained, type DeleteAppCascadeTarget, type DeleteAppCascadeTargetType, type DeploymentSettingsTemplate, type DeploymentSettingsTemplateOptions, type DiffEntry, type DiscoveryApi, type DuplicateRuleArtifact, type DuplicateRuleCondition, type DuplicateRuleMatch, type DuplicateRuleStatus, type EntityMetadata, type EntityPrivilege, type EntityPrivilegeInfo, type EnvironmentLanguages, type EnvironmentVariableArtifact, type EnvironmentVariableSetting, type EnvironmentVariableType, type EnvironmentVariableValue, type ExportSolutionOptions, type ExportSolutionResult, type FailedPushResult, type FeatureState, type FetchArtifactOptions, type FetchSolutionResult, type FetchSolutionSkippedComponent, type FieldPermission, type FieldPermissionUnmaskedRead, type FieldSecurityProfileArtifact, type FilterCondition, type FilterGroup, type FindResult, type FindTablesOptions, type FindableKind, type FormArtifact, type FormCell, type FormColumn, type FormControl, type FormCustomControl, type FormGenPageEmbed, type FormRow, type FormSection, type FormSecurityRolesOptions, type FormTab, type GenPageArtifact, type GenPageBag, type GenPageConversationEntry, type GenPageFile, type GenPageFileContent, type GenPageIteration, type GenPageJsonValue, type GenPageRuntimeTypesDetail, type GenPageRuntimeTypesOptions, type GenPageTurn, type GenPageTypeScript, type GenPageTypeScriptProvider, type GetSearchSettingsOptions, type GlobalOptionSetCreated, HEADER_NAV_BOOLEAN_RULE, type HttpClient, type HttpResponse, type HybridBag, INSPECTION_NOT_SUPPORTED_CODE, INSPECTION_UNREADABLE_CODE, type ImportSolutionOptions, type ImportSolutionResult, IncompatibleWorkspaceError, type InsertStatusValueOptions, type InspectionApi, type InspectionApiOptions, InspectionUnreadableError, InvalidArgumentError, type JobToBeDone, JsonPointerError, type JsonResourceRead, type LabelText, type ListOptions, LocalEditsWouldBeLostError, type LocalizedText, type LockUnlockAction, type ManifestBatchOperation, type MoveElementOptions, NodeFileSystemStorage, type NodePredicate, type NonEmpty, type NotAttemptedPushResult, NotImplementedError, type OwnershipType, type PartialPushResult, type PartialWriteTokens, PathNotFoundError, PathTraversalError, type PendingPublish, type PersonaRoleSpec, type PlanPromotionInput, type PrivilegeScope, type PromotionApi, type PromotionApiOptions, type PromotionApplyOptions, type PromotionCheck, type PromotionCheckResult, type PromotionCodec, type PromotionCoverage, type PromotionEnvironment, PromotionError, type PromotionErrorCode, type PromotionIdentity, type PromotionIntent, type PromotionJournal, type PromotionJournalRecord, type PromotionJson, type PromotionLimits, type PromotionObservation, type PromotionPhase, type PromotionPlan, type PromotionProblem, type PromotionReceipt, type PromotionRequirement, type PromotionResult, type PromotionState, type PromotionStep, type PromptColumn, type PromptSpec, type PublishResult, type PublishScope, PublishScopeIncompleteError, type PublishState, type PushAllPreview, type PushArtifactOptions, type PushFacts, type PushIdentity, type PushMutation, type PushOutcome, type PushPreparation, type PushPreparationConcurrency, type PushPreparationOptions, type PushPreparationRemoteRisk, type PushPreparedOptions, type PushPreview, type PushPreviewAction, type PushPreviewComponent, type PushPreviewComponentLayers, type PushPreviewConcurrency, type PushPreviewConcurrencyVerdict, type PushPreviewFinding, type PushPreviewLayer, type PushPreviewObservation, type PushPreviewOptions, type PushPreviewOutcome, type PushPreviewPublish, type PushPreviewSolution, type PushResult, type QueryRecordsOptions, type RawNode, type ReadOnlyConnection, type ReadOnlyConnectionObservation, type ReadResourceFailureReason, type ReadResourcePaging, type ReadResourcePagingEvidence, type ReadResourcePlane, type ReadResourceRequest, type ReadResourceResponseKind, type RecommendationAction, type RecommendationActionStepMeta, type RecommendationApplyAction, type RecordCreated, type RecordData, type RecordIdsBeforeSend, type RecordQueryResult, type RecordWriteCode, type RecordWriteGroup, type RecordWriteOutcome, type RecordWriteOutcomeKind, type Recording, type RecordsApi, type RecordsCreated, type RefusedPushResult, type RelationshipCreated, type RelationshipMetadata, type RelationshipType, type RemoteDeleteCode, type RemoteDeleteDone, type RemoteDeleteOptions, type RemoteDeleteOutcome, type RemoteDeleteWithRecovery, type RemoveRowSummaryResult, type RequestOptions, type ResolvedArtifact, type ResourceRead, type ResourceReadOf, type RoleAssignment, type RoleResult, type RowBag, type SafeError, type SafeErrorPhase, type SavedFollowUp, type SavedPushResult, type SchemaApi, type SchemaComponent, type SchemaWriteCode, type SchemaWriteDone, type SchemaWriteOutcome, type SchemaWriteOutcomeKind, type ScopePublication, type ScopePublicationEvidence, type ScopePublicationPart, type ScopePublicationRequest, SdkError, SdkOperationStoppedError, type SearchEnvironmentSettings, type SearchIndexStatus, type SearchSettings, type SearchTableSettings, type SecurityApi, type SeedBind, type SeedEntityGroup, type SeedRecord, type SeedRecordGraphOptions, type SeedRecordGraphOutcomes, type SetAppAiFeaturesOptions, type SetAppAiFeaturesResult, type SetAppThemeOptions, type SetAppThemeResult, type SetBusinessRequiredAction, type SetDefaultValueAction, type SetFieldValueAction, type SetVisibilityAction, type SettingScope, type SettingValue, type ShowErrorMessageAction, type SinglePushResult, type SiteMap, type SiteMapArea, type SiteMapGroup, type SiteMapSubArea, type SolutionDeploymentSettings, type SolutionInfo, type SolutionsApi, type SortExpression, StaleArtifactError, THEME_PALETTE_SLOTS, type TableCreated, TableSearchNotAllowedError, type TableSummary, type TextResourceRead, type ThemeColor, type ThemePaletteSlot, type TranslationExport, type TypedArtifact, type UnchangedPushResult, type UnknownPushResult, type UpdateColumnByIdentityOptions, type UpdateColumnOptions, type UpdateTableOptions, type UpdateWebResourceOptions, type UpsertKey, UpsertOutcomeUnknownError, type UpsertRecordOptions, type UpsertRecordResult, ValidationError, type ValidationIssue, VersionConflictError, type ViewArtifact, type ViewColumn, type ViewLinkEntity, type WebResourceType, WebResourceUnverifiedError, type WebResourcesApi, type WorkspaceKey, type WorkspaceManifest, WorkspaceManifestNotRecordedError, WorkspaceNotInitializedError, WorkspaceOrgMismatchError, type WorkspaceStorage, type WrapperInfo, attachCause, createAppSettingsApi, createAuthoringSession, createConnectivityApi, createDataverseConnection, createDiscoveryApi, createInspectionApi, createNodeWorkspaceStorage, createPromotionApi, createRecordsApi, createSchemaApi, createSecurityApi, createSolutionsApi, createWebResourcesApi, defaultDashboard, disposeConnection, getEntitySetName, loadNodeTypeScript, projectConnectorOperationSchema, projectConnectorOperations, readCleanupWarnings, readDashboardRow, readOnlyConnection, readPartialEnrichment, readPartialTokens, readRecordWriteOutcome, readRemoteDeleteOutcome, readSchemaWriteOutcome, sendChangeSet, sendRequest, toSafeError, withCleanupWarnings, withPartialEnrichment, withPartialTokens, withReadConfiguration, withSessionTransport, withSolution, withTransport, withoutSolution, writeDashboardRow };
