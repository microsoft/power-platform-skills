/**
 * Tamagui v3 shared UI components — scaffolded at project creation.
 * Import from here. Never re-define inline in screen files.
 *
 * Usage:
 *   import { LoadingState, ErrorState, EmptyState, ScreenHeader,
 *            ModalHeader, BottomActionBar, FloatingActionButton, FilterChipRow, FormField, RowPick,
 *            StatusPill, StatTile, MetricPill, MediaCard, Hero, SectionHeader,
 *            AvatarInitials, InfoRow, ActionRow, Gradient } from '@/components';
 */

import React, { useState } from 'react';
import { Image, ScrollView } from 'react-native';
import { YStack, XStack, ZStack, Text, Button, useTheme } from 'tamagui';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { gradients, shadows, type GradientName } from '@/tokens';

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

// ─── Gradient ────────────────────────────────────────────────────────────────

export function Gradient({
  name,
  style,
  children,
}: {
  name: GradientName;
  style?: object;
  children?: React.ReactNode;
}) {
  return (
    <LinearGradient colors={[...gradients[name]]} style={[{ borderRadius: 12 }, style]}>
      {children}
    </LinearGradient>
  );
}

// ─── StatusPill ───────────────────────────────────────────────────────────────

export type StatusVariant =
  | 'overdue'
  | 'complete'
  | 'in-progress'
  | 'pending'
  | 'draft'
  | 'cancelled';

const STATUS_STYLES = {
  overdue:       { bg: 'statusOverdueBg',    text: 'statusOverdue',    label: 'Overdue' },
  complete:      { bg: 'statusCompleteBg',   text: 'statusComplete',   label: 'Complete' },
  'in-progress': { bg: 'statusInProgressBg', text: 'statusInProgress', label: 'In Progress' },
  pending:       { bg: 'statusPendingBg',    text: 'statusPending',    label: 'Pending' },
  draft:         { bg: 'statusDraftBg',      text: 'statusDraft',      label: 'Draft' },
  cancelled:     { bg: 'statusCancelledBg',  text: 'statusCancelled',  label: 'Cancelled' },
} as const satisfies Record<StatusVariant, { bg: string; text: string; label: string }>;

export function StatusPill({
  status,
  label,
}: {
  status: StatusVariant;
  label?: string;
}) {
  const s = STATUS_STYLES[status];
  return (
    <XStack
      bg={s.bg}
      px="2"
      py="1"
      rounded="10"
      items="center"
      aria-label={`Status: ${label ?? s.label}`}
    >
      <Text fontSize="1" fontWeight="600" color={s.text}>{label ?? s.label}</Text>
    </XStack>
  );
}

// ─── StatTile ─────────────────────────────────────────────────────────────────

export function StatTile({
  label,
  value,
  trend,
  trendUp,
  iconName,
}: {
  label: string;
  value: string | number;
  trend?: string;
  trendUp?: boolean;
  iconName?: IoniconName;
}) {
  const theme = useTheme();

  return (
    <YStack
      bg="color2"
      rounded="4"
      p="3"
      gap="1"
      flex={1}
      minW={0}
      {...shadows.sm}
      aria-label={`${label}: ${value}${trend ? ', trend ' + trend : ''}`}
    >
      <XStack items="center" gap="1.5">
        {iconName && <Ionicons name={iconName} size={14} color={theme.color10.val} />}
        <Text fontSize="2" color="color10" flex={1} numberOfLines={2}>{label}</Text>
      </XStack>
      <Text fontSize="8" fontWeight="700" color="color12">{String(value)}</Text>
      {trend && (
        <Text fontSize="1" color={`${trendUp ? "statusComplete" : "statusOverdue"}`} fontWeight="600">
          {trend}
        </Text>
      )}
    </YStack>
  );
}

// ─── MetricPill ───────────────────────────────────────────────────────────────

export type MetricPillTone = 'neutral' | 'danger' | 'info' | 'warning' | 'success';

const METRIC_DOT_COLORS = {
  neutral: 'accentBase',
  danger: 'statusOverdue',
  info: 'statusInProgress',
  warning: 'statusPending',
  success: 'statusComplete',
} as const satisfies Record<MetricPillTone, string>;

export function MetricPill({
  count,
  label,
  tone = 'neutral',
  selected = false,
  onPress,
}: {
  count: number | string;
  label: string;
  tone?: MetricPillTone;
  selected?: boolean;
  onPress?: () => void;
}) {
  return (
    <XStack
      items="center"
      gap="2"
      px="3"
      py="2"
      minH={38}
      rounded="10"
      bg={selected ? 'accentBase' : 'surface1'}
      borderWidth={1}
      borderColor={selected ? 'accentBase' : 'border-color'}
      scale="press:0.97"
      onPress={onPress}
      role={onPress ? 'button' : undefined}
      aria-pressed={onPress ? selected : undefined}
      aria-label={`${count} ${label}`}
    >
      <YStack
        width={7}
        height={7}
        rounded={4}
        bg={selected ? 'accentOnAccent' : METRIC_DOT_COLORS[tone]}
      />
      <Text fontSize="3" fontWeight="700" color={selected ? 'accentOnAccent' : 'color12'}>
        {String(count)}
      </Text>
      <Text fontSize="3" fontWeight="500" color={selected ? 'accentOnAccent' : 'color11'}>
        {label}
      </Text>
    </XStack>
  );
}

// ─── MediaCard ────────────────────────────────────────────────────────────────

export function MediaCard({
  imageUri,
  fallbackIcon = 'image-outline',
  imageHeight = 144,
  eyebrow,
  title,
  subtitle,
  topLeftBadge,
  topRightBadge,
  footer,
  width,
  onPress,
}: {
  imageUri?: string;
  fallbackIcon?: IoniconName;
  imageHeight?: number;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  topLeftBadge?: React.ReactNode;
  topRightBadge?: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
  onPress?: () => void;
}) {
  const theme = useTheme();
  // Track the exact URI that failed rather than a sticky boolean so a refresh
  // supplying a corrected imageUri mounts and requests the replacement photo.
  const [failedUri, setFailedUri] = useState<string | undefined>(undefined);
  const showImage = Boolean(imageUri) && failedUri !== imageUri;

  const headerAndBody = (
    <YStack
      width="100%"
      scale={onPress ? 'press:0.98' : undefined}
      onPress={onPress}
      role={onPress ? 'button' : undefined}
      aria-label={onPress ? title : undefined}
    >
      <YStack height={imageHeight} width="100%" bg="accentSoft" position="relative" items="center" justify="center">
        {showImage ? (
          <Image
            source={{ uri: imageUri }}
            style={{ width: '100%', height: '100%' }}
            resizeMode="cover"
            onError={() => setFailedUri(imageUri)}
          />
        ) : (
          <Ionicons name={fallbackIcon} size={36} color={theme.accentBase.val} />
        )}
        {(topLeftBadge || topRightBadge) && (
          <XStack
            position="absolute"
            t={10}
            l={10}
            r={10}
            items="center"
            justify="space-between"
            gap="2"
            pointerEvents="none"
          >
            <XStack>{topLeftBadge}</XStack>
            <XStack>{topRightBadge}</XStack>
          </XStack>
        )}
      </YStack>
      <YStack px="3" pt="3" pb={footer ? '1.5' : '3'} gap="1.5">
        {eyebrow && (
          <Text fontSize="1" fontWeight="700" color="color10" text="left" numberOfLines={1}>
            {eyebrow.toUpperCase()}
          </Text>
        )}
        <Text fontSize="4" fontWeight="700" color="color12" text="left" numberOfLines={2}>
          {title}
        </Text>
        {subtitle && (
          <Text fontSize="2" color="color10" text="left" numberOfLines={2}>
            {subtitle}
          </Text>
        )}
      </YStack>
    </YStack>
  );

  return (
    <YStack
      width={width ?? '100%'}
      rounded="4"
      overflow="hidden"
      bg="surface1"
      borderWidth={1}
      borderColor="border-color"
      {...shadows.sm}
    >
      {headerAndBody}
      {footer && <YStack px="3" pb="3" pt="1">{footer}</YStack>}
    </YStack>
  );
}

// ─── Hero ─────────────────────────────────────────────────────────────────────

export function Hero({
  title,
  subtitle,
  gradient = 'hero',
  variant = 'card',
  action,
}: {
  title: string;
  subtitle?: string;
  gradient?: GradientName;
  variant?: 'card' | 'banner';
  action?: { label: string; iconName?: IoniconName; onPress: () => void };
}) {
  const theme = useTheme();
  const content = (
    <YStack px="4" py="4" gap="1">
      <XStack items="center" justify="space-between" gap="3">
        <YStack gap="1" flex={1}>
          <Text fontSize="6" fontWeight="700" color={variant === 'card' ? 'accentOnAccent' : 'white'} text="left" numberOfLines={2}>
            {title}
          </Text>
          {subtitle && (
            <Text fontSize="3" color={variant === 'card' ? 'accentOnAccent' : 'white'} opacity={0.9} text="left" numberOfLines={2}>
              {subtitle}
            </Text>
          )}
        </YStack>
        {action && (
          <Button
            size="sm"
            height="3"
            bg={variant === 'card' ? 'surface1' : 'transparent'}
            borderColor={variant === 'card' ? 'surface1' : 'rgba(255,255,255,0.7)'}
            borderWidth={1.5}
            variant={variant === 'card' ? undefined : 'quiet'}
            onPress={action.onPress}
            icon={action.iconName ? <Ionicons name={action.iconName} size={16} color={variant === 'card' ? theme.accentBase.val : 'white'} /> : undefined}
          >
            <Button.Text color={variant === 'card' ? 'accentBase' : 'white'}>{action.label}</Button.Text>
          </Button>
        )}
      </XStack>
    </YStack>
  );

  if (variant === 'card') {
    return (
      <YStack rounded="4" bg="accentBase" overflow="hidden" {...shadows.sm}>
        {content}
      </YStack>
    );
  }

  return (
    <Gradient name={gradient} style={{ borderRadius: 0 }}>
      {content}
    </Gradient>
  );
}

// ─── SectionHeader ────────────────────────────────────────────────────────────

export function SectionHeader({
  title,
  action,
}: {
  title: string;
  action?: { label: string; onPress: () => void };
}) {
  return (
    <XStack items="center" justify="space-between" mb="2">
      <Text fontSize="5" fontWeight="600" color="color11">{title}</Text>
      {action && (
        <Button size="sm" height="3" hitSlop={8} variant="quiet" onPress={action.onPress}>
          <Text fontSize="3" color="accentDeep">{action.label}</Text>
        </Button>
      )}
    </XStack>
  );
}

// ─── AvatarInitials ───────────────────────────────────────────────────────────

export function AvatarInitials({
  name,
  size = 'md',
  statusDot,
}: {
  name: string;
  size?: 'sm' | 'md' | 'lg';
  statusDot?: 'online' | 'away' | 'offline';
}) {
  const dim = { sm: 28, md: 36, lg: 48 }[size];
  const fontSizes = { sm: '1', md: '2', lg: '4' } as const;
  const fontSize = fontSizes[size];
  const initials = name.split(' ').map(word => word[0]).slice(0, 2).join('').toUpperCase();
  const dotColors = { online: 'statusComplete', away: 'statusPending', offline: 'statusDraft' } as const;

  return (
    <ZStack width={dim} height={dim}>
      <YStack width={dim} height={dim} rounded={dim / 2} bg="blue3" items="center" justify="center" aria-label={name}>
        <Text fontSize={fontSize} fontWeight="600" color="blue10">{initials}</Text>
      </YStack>
      {statusDot && (
        <YStack
          position="absolute"
          b={0}
          r={0}
          width={10}
          height={10}
          rounded={5}
          bg={dotColors[statusDot]}
          borderWidth={2}
          borderColor="background"
        />
      )}
    </ZStack>
  );
}

// ─── InfoRow ──────────────────────────────────────────────────────────────────

export function InfoRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: string | number;
  mono?: boolean;
}) {
  return (
    <XStack justify="space-between" py="2" items="center">
      <Text color="color10" fontSize="4" flex={1}>{label}</Text>
      <Text
        fontSize="4"
        fontWeight="500"
        fontFamily={mono ? 'mono' : undefined}
        color="color12"
        text="right"
        flex={1}
        numberOfLines={1}
      >
        {String(value)}
      </Text>
    </XStack>
  );
}

// ─── ActionRow ────────────────────────────────────────────────────────────────

export function ActionRow({
  iconName,
  label,
  subtitle,
  onPress,
  destructive,
}: {
  iconName?: IoniconName;
  label: string;
  subtitle?: string;
  onPress: () => void;
  destructive?: boolean;
}) {
  const theme = useTheme();

  return (
    <XStack
      items="center"
      gap="3"
      py="3"
      px="4"
      minH={48}
      bg="press:color3"
      onPress={onPress}
      role="button"
      aria-label={label}
    >
      {iconName && (
        <Ionicons
          name={iconName}
          size={18}
          color={destructive ? theme.statusOverdue.val : theme.color10.val}
        />
      )}
      <YStack flex={1} gap="0-5">
        <Text fontSize="4" color={`${destructive ? "statusOverdue" : "color12"}`}>{label}</Text>
        {subtitle && <Text fontSize="2" color="color10">{subtitle}</Text>}
      </YStack>
      <Ionicons name="chevron-forward" size={16} color={theme.color10.val} />
    </XStack>
  );
}

// ─── LoadingState ────────────────────────────────────────────────────────────

export function LoadingState({
  rows = 6,
  variant = 'list',
}: {
  rows?: number;
  variant?: 'list' | 'detail' | 'form';
}) {
  if (variant === 'detail') {
    return (
      <YStack flex={1} gap="3" p="4">
        <YStack bg="color4" height={22} width="55%" rounded="2" />
        <YStack bg="color4" height={14} width="35%" rounded="2" />
        <YStack bg="color4" height={1} width="100%" my="2" />
        {Array.from({ length: rows }).map((_, i) => (
          <XStack key={i} justify="space-between" py="2">
            <YStack bg="color4" height={14} width="30%" rounded="2" />
            <YStack bg="color4" height={14} width="45%" rounded="2" />
          </XStack>
        ))}
      </YStack>
    );
  }

  return (
    <YStack gap="3" p="4">
      {Array.from({ length: rows }).map((_, i) => (
        <XStack key={i} items="center" gap="3" py="3" borderBottomWidth={0.5} borderBottomColor="border-color">
          <YStack height={14} flex={1} bg="color4" rounded="2" />
          <YStack height={22} width={48} bg="color4" rounded="10" />
        </XStack>
      ))}
    </YStack>
  );
}

// ─── ErrorState ──────────────────────────────────────────────────────────────

export function ErrorState({
  message,
  onRetry,
  title = 'Something went wrong',
}: {
  message: string;
  onRetry: () => void;
  title?: string;
}) {
  const theme = useTheme();

  return (
    <YStack flex={1} items="center" justify="center" p="6" gap="3">
      <Ionicons name="alert-circle" size={48} color={theme.statusOverdue.val} />
      <Text fontSize="6" fontWeight="700" color="color12">{title}</Text>
      <Text color="color10" text="center">{message}</Text>
      <Button onPress={onRetry}>Try again</Button>
    </YStack>
  );
}

// ─── EmptyState ──────────────────────────────────────────────────────────────

export function EmptyState({
  icon = 'document-outline',
  title,
  message,
  actionLabel,
  onAction,
}: {
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  title: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const theme = useTheme();

  return (
    <YStack flex={1} items="center" justify="center" p="6" gap="3">
      <Ionicons name={icon} size={48} color={theme.color10.val} />
      <Text fontSize="5" fontWeight="600" color="color12">{title}</Text>
      <Text color="color10" text="center" fontSize="4">{message}</Text>
      {actionLabel && onAction && (
        <Button bg="accentBase" onPress={onAction}>
          <Button.Text color="accentOnAccent">{actionLabel}</Button.Text>
        </Button>
      )}
    </YStack>
  );
}

// ─── BottomActionBar ─────────────────────────────────────────────────────────

export function BottomActionBar({
  children,
  includeSafeArea = false,
}: {
  children: React.ReactNode;
  /** Set true only on non-tab screens that do not already apply bottom SafeAreaView insets. */
  includeSafeArea?: boolean;
}) {
  const insets = useSafeAreaInsets();
  return (
    <YStack
      px="4"
      pt="3"
      pb={includeSafeArea && insets.bottom > 0 ? insets.bottom + 12 : 12}
      bg="surface1"
      borderTopWidth={1}
      borderTopColor="border-color"
      gap="2"
    >
      {children}
    </YStack>
  );
}

// ─── FloatingActionButton ───────────────────────────────────────────────────

export function FloatingActionButton({
  label,
  iconName = 'add',
  onPress,
  extended = false,
  includeSafeArea = false,
}: {
  label: string;
  iconName?: IoniconName;
  onPress: () => void;
  extended?: boolean;
  /** Set true only on non-tab screens that do not already apply bottom SafeAreaView insets. */
  includeSafeArea?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const theme = useTheme();
  return (
    <Button
      position="absolute"
      r={20}
      b={includeSafeArea ? insets.bottom + 16 : 16}
      width={extended ? undefined : 56}
      height={56}
      px={extended ? '4' : 0}
      rounded="10"
      bg="accentBase"
      boxShadow="0 4px 16px rgba(0, 0, 0, 0.12)"
      scale="press:0.96"
      onPress={onPress}
      role="button"
      aria-label={label}
      icon={<Ionicons name={iconName} size={22} color={theme.accentOnAccent.val} />}
    >
      {extended ? <Button.Text color="accentOnAccent">{label}</Button.Text> : null}
    </Button>
  );
}

// ─── FilterChipRow ──────────────────────────────────────────────────────────

export type FilterChipOption = {
  key: string;
  label: string;
  count?: number;
};

export function FilterChipRow({
  options,
  selectedKey,
  onChange,
}: {
  options: FilterChipOption[];
  selectedKey: string;
  onChange: (key: string) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}
    >
      {options.map((option) => {
        const selected = option.key === selectedKey;
        const label = typeof option.count === 'number' ? `${option.label} ${option.count}` : option.label;
        return (
          <Button
            key={option.key}
            size="sm"
            height="3"
            rounded="10"
            px="3"
            minH={36}
            bg={`${selected ? "accentBase" : "surface2"}`}
            borderWidth={selected ? 0 : 1}
            borderColor="border-color"
            scale="press:0.98"
            onPress={() => onChange(option.key)}
            role="button"
            aria-pressed={selected}
            aria-label={label}
          >
            <Button.Text color={`${selected ? "accentOnAccent" : "color11"}`}>{label}</Button.Text>
          </Button>
        );
      })}
    </ScrollView>
  );
}

// ─── ScreenHeader ────────────────────────────────────────────────────────────

export function ScreenHeader({
  title,
  subtitle,
  status,
  meta,
  rightAction,
  children,
}: {
  title: string;
  subtitle?: string;
  status?: React.ReactNode;
  meta?: React.ReactNode;
  rightAction?: React.ReactNode;
  children?: React.ReactNode;
}) {
  // Top padding of its own: a browser reports a zero safe-area inset, so in the web preview the
  // title would otherwise touch the top edge. On a device it adds a little air below the inset.
  return (
    <YStack px="5" pt="3" pb="3" gap="2" borderBottomWidth={1} borderBottomColor="border-color">
      <XStack items="center" justify="space-between" gap="3">
        <YStack flex={1} gap="1">
          <XStack items="center" gap="2" flexWrap="wrap">
            {/* An explicit line height: a long title wraps beside the right action, and without one
                the two lines overlap on web, where Tamagui keeps the default token's smaller height. */}
            <Text fontSize={28} lineHeight="34px" fontWeight="700" letterSpacing={0}>{title}</Text>
            {status}
          </XStack>
          {subtitle && (
            <Text fontSize={13} color="color10" fontWeight="500">{subtitle}</Text>
          )}
        </YStack>
        {rightAction}
      </XStack>
      {meta}
      {children}
    </YStack>
  );
}

// ─── ModalHeader ─────────────────────────────────────────────────────────────

export function ModalHeader({
  title,
  onCancel,
  onSave,
  saveLabel = 'Save',
  saving = false,
}: {
  title: string;
  onCancel: () => void;
  onSave?: () => void;
  saveLabel?: string;
  saving?: boolean;
}) {
  return (
    <XStack px="4" pt="5" pb="3" items="center" justify="space-between">
      <Button variant="quiet" onPress={onCancel}>Cancel</Button>
      <Text fontSize={17} fontWeight="700">{title}</Text>
      {onSave ? (
        <Button variant="quiet" onPress={onSave} disabled={saving}>
          <Text fontWeight="600">{saveLabel}</Text>
        </Button>
      ) : (
        <YStack width={56} />
      )}
    </XStack>
  );
}

// ─── FormField ───────────────────────────────────────────────────────────────

export function FormField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <YStack gap="2">
      <Text fontSize={11} fontWeight="700" color="color10" letterSpacing={0.6}>
        {label.toUpperCase()}
      </Text>
      {children}
    </YStack>
  );
}

// ─── RowPick ─────────────────────────────────────────────────────────────────

export function RowPick({
  label,
  subtitle,
  selected,
  onPress,
}: {
  label: string;
  subtitle?: string;
  selected: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <XStack
      px="3"
      py="3"
      minH={48}
      items="center"
      justify="space-between"
      rounded="3"
      borderWidth={1}
      borderColor={`${selected ? "accentBase" : "border-color"}`}
      bg={`${selected ? "accentBase" : "background"}`}
      opacity="press:0.7"
      onPress={onPress}
      role="button"
      aria-label={label}
      aria-pressed={selected}
    >
      <YStack>
        <Text fontSize={15} fontWeight="600" color={`${selected ? "accentOnAccent" : "color12"}`}>{label}</Text>
        {subtitle ? (
          <Text fontSize={12} color={`${selected ? "accentOnAccent" : "color10"}`} mt="1">
            {subtitle}
          </Text>
        ) : null}
      </YStack>
      {selected && (
        <Ionicons name="checkmark-circle" size={20} color={theme.accentOnAccent.val} />
      )}
    </XStack>
  );
}
