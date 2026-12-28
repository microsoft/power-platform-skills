/**
 * Tamagui v3 shared UI components — scaffolded at project creation.
 * Import from here. Never re-define inline in screen files.
 *
 * Usage:
 *   import { LoadingState, ErrorState, EmptyState, ScreenHeader,
 *            ModalHeader, BottomActionBar, FloatingActionButton, FilterChipRow, FormField, RowPick,
 *            StatusPill, StatTile, MetricPill, ScrollRow, ProgressBar, MediaCard, Hero,
 *            SectionHeader, AvatarInitials, InfoRow, ActionRow, SearchField, DateField,
 *            SwipeableRow, ConfirmDialog, Gradient } from '@/components';
 */

import React, { useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import { AlertDialog, YStack, XStack, ZStack, Text, Button, Input, useTheme, useThemeName } from 'tamagui';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { gradients, shadows, type GradientName } from '@/tokens';

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

// React Native has no `aria-pressed`, and browsers reject `aria-selected` on a button.
const selectedState = (selected: boolean) =>
  Platform.OS === 'web' ? { 'aria-pressed': selected } : { 'aria-selected': selected };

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
      bg="surface1"
      borderWidth={1}
      borderColor="surface3"
      rounded="4"
      p="3"
      gap="1"
      flex={1}
      minW={0}
      {...shadows.sm}
      aria-label={`${label}: ${value}${trend ? ', trend ' + trend : ''}`}
    >
      <XStack items="center" gap="1.5">
        {iconName && <Ionicons name={iconName} size={14} color={theme.text1.val} />}
        <Text fontSize="2" color="text1" flex={1} numberOfLines={2}>{label}</Text>
      </XStack>
      <Text fontSize="8" fontWeight="700" color="text0">{String(value)}</Text>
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
      minH={44}
      rounded="10"
      bg={selected ? 'accentBase' : 'surface1'}
      borderWidth={1}
      borderColor={selected ? 'accentBase' : 'surface3'}
      scale="press:0.97"
      onPress={onPress}
      role={onPress ? 'button' : undefined}
      tabIndex={onPress ? 0 : undefined}
      {...(onPress ? selectedState(selected) : null)}
      aria-label={`${count} ${label}`}
    >
      <YStack
        width={7}
        height={7}
        rounded={4}
        bg={selected ? 'accentOnAccent' : METRIC_DOT_COLORS[tone]}
      />
      <Text fontSize="3" fontWeight="700" color={selected ? 'accentOnAccent' : 'text0'}>
        {String(count)}
      </Text>
      <Text fontSize="3" fontWeight="500" color={selected ? 'accentOnAccent' : 'text1'}>
        {label}
      </Text>
    </XStack>
  );
}

// ─── ScrollRow ────────────────────────────────────────────────────────────────

/** Config v5's `px-4` page margin in pixels, so an edge-to-edge row starts in line with the content around it. */
const PAGE_MARGIN = 18;

/** One sideways-scrolling row of `MetricPill`s or `MediaCard`s. Render it outside any `px-4` wrapper. */
export function ScrollRow({
  children,
  label,
  gap = 8,
  itemWidth,
}: {
  children: React.ReactNode;
  label?: string;
  gap?: number;
  /** The shared width of a row of cards, so a swipe always stops with a whole card in view. */
  itemWidth?: number;
}) {
  return (
    <ScrollView
      horizontal
      aria-label={label}
      showsHorizontalScrollIndicator={false}
      decelerationRate={itemWidth ? 'fast' : 'normal'}
      snapToInterval={itemWidth ? itemWidth + gap : undefined}
      // On a device a horizontal ScrollView otherwise grows to fill the column it sits in.
      style={{ flexGrow: 0 }}
      contentContainerStyle={{ gap, paddingHorizontal: PAGE_MARGIN, alignItems: 'stretch' }}
    >
      {children}
    </ScrollView>
  );
}

// ─── ProgressBar ──────────────────────────────────────────────────────────────

/** Progress from 0 to 1. Set `onAccent` inside a `Hero`, where accent and status colours disappear. */
export function ProgressBar({
  value,
  label,
  onAccent = false,
}: {
  value: number;
  label: string;
  onAccent?: boolean;
}) {
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  const color = onAccent ? 'accentOnAccent' : 'accentBase';
  return (
    <YStack
      // Tamagui v3 renders web views unpositioned, so without this the track would cover the page.
      position="relative"
      height={8}
      width="100%"
      rounded={4}
      overflow="hidden"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <YStack position="absolute" t={0} b={0} l={0} r={0} bg={onAccent ? 'accentOnAccent' : 'surface3'} opacity={onAccent ? 0.3 : 1} />
      {/* Explicit height={8} and position="relative": percentage height inside a column stack collapses to 0px on web. */}
      <YStack position="relative" height={8} width={`${percent}%`} rounded={4} bg={color} />
    </YStack>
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
      tabIndex={onPress ? 0 : undefined}
      aria-label={onPress ? title : undefined}
    >
      <YStack height={imageHeight} width="100%" bg="accentSoft" position="relative" items="center" justify="center" overflow="hidden">
        {showImage ? (
          <Image
            source={{ uri: imageUri }}
            style={{ width: '100%', height: '100%' }}
            contentFit="cover"
            transition={150}
            // expo-image's transition path on web reads accessibilityLabel rather than alt.
            alt={title}
            accessibilityLabel={title}
            onError={() => setFailedUri(imageUri)}
          />
        ) : (
          // Framed surface medallion over the soft brand tint so cards without photos still read as designed headers
          <YStack
            width={64}
            height={64}
            rounded={32}
            bg="surface1"
            borderWidth={1}
            borderColor="surface3"
            items="center"
            justify="center"
            {...shadows.sm}
          >
            <Ionicons name={fallbackIcon} size={28} color={theme.accentDeep.val} />
          </YStack>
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
          <Text fontSize="1" fontWeight="700" color="text1" text="left" numberOfLines={1}>
            {eyebrow.toUpperCase()}
          </Text>
        )}
        <Text fontSize="4" fontWeight="700" color="text0" text="left" numberOfLines={2}>
          {title}
        </Text>
        {subtitle && (
          <Text fontSize="2" color="text1" text="left" numberOfLines={2}>
            {subtitle}
          </Text>
        )}
      </YStack>
    </YStack>
  );

  return (
    <YStack
      width={width ?? '100%'}
      justify="space-between"
      rounded="4"
      overflow="hidden"
      bg="surface1"
      borderWidth={1}
      borderColor="surface3"
      {...shadows.sm}
    >
      {headerAndBody}
      {footer && <YStack px="3" pb="3" pt="1">{footer}</YStack>}
    </YStack>
  );
}

// ─── Hero ─────────────────────────────────────────────────────────────────────

export function Hero({
  eyebrow,
  title,
  subtitle,
  iconName,
  gradient = 'hero',
  variant = 'card',
  action,
  children,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  iconName?: IoniconName;
  gradient?: GradientName;
  variant?: 'card' | 'banner';
  action?: { label: string; iconName?: IoniconName; onPress: () => void };
  children?: React.ReactNode;
}) {
  const theme = useTheme();
  const { fontScale } = useWindowDimensions();
  // Room the words need before the action may sit beside them. With less, the action wraps to its
  // own row, so a narrow phone or a larger text setting never cuts the title off.
  const wordsWidth = (iconName ? 190 : 150) * Math.max(1, fontScale);
  const fg = variant === 'card' ? 'accentOnAccent' : 'white';
  const content = (
    <YStack px="4" py="4" gap="3">
      <XStack items="center" justify="space-between" gap="3" flexWrap="wrap">
        <XStack items="center" gap="3" style={{ flexGrow: 1, flexShrink: 1, flexBasis: wordsWidth }}>
          {iconName && (
            <YStack
              width={44}
              height={44}
              rounded="3"
              bg={variant === 'card' ? 'surface1' : 'rgba(255,255,255,0.18)'}
              items="center"
              justify="center"
            >
              <Ionicons name={iconName} size={22} color={variant === 'card' ? theme.accentDeep.val : 'white'} />
            </YStack>
          )}
          <YStack gap="1" flex={1}>
            {eyebrow && (
              <Text fontSize="1" fontWeight="700" color={fg} text="left" numberOfLines={2}>
                {eyebrow.toUpperCase()}
              </Text>
            )}
            <Text fontSize="6" fontWeight="700" color={fg} text="left" numberOfLines={3}>
              {title}
            </Text>
          </YStack>
        </XStack>
        {action && (
          <Button
            size="sm"
            minH={44}
            px="3.5"
            rounded="10"
            bg={variant === 'card' ? 'surface1' : 'transparent'}
            borderColor={variant === 'card' ? 'surface1' : 'rgba(255,255,255,0.7)'}
            borderWidth={1.5}
            variant={variant === 'card' ? undefined : 'quiet'}
            onPress={action.onPress}
          >
            <XStack items="center" gap="1.5">
              {action.iconName && (
                <Ionicons name={action.iconName} size={16} color={variant === 'card' ? theme.accentDeep.val : 'white'} />
              )}
              <Button.Text fontWeight="600" color={variant === 'card' ? 'accentDeep' : 'white'}>
                {action.label}
              </Button.Text>
            </XStack>
          </Button>
        )}
      </XStack>
      {subtitle && (
        <Text fontSize="3" color={fg} text="left" numberOfLines={3}>
          {subtitle}
        </Text>
      )}
      {children}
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
      <Text fontSize="5" fontWeight="600" color="text0">{title}</Text>
      {action && (
        <Button size="sm" minH={44} px="2" variant="quiet" onPress={action.onPress}>
          <Text fontSize="3" fontWeight="600" color="accentDeep">{action.label}</Text>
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
      <YStack width={dim} height={dim} rounded={dim / 2} bg="accentSoft" items="center" justify="center" aria-label={name}>
        <Text fontSize={fontSize} fontWeight="600" color="text0">{initials}</Text>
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
      <Text color="text1" fontSize="4" flex={1}>{label}</Text>
      <Text
        fontSize="4"
        fontWeight="500"
        fontFamily={mono ? 'mono' : undefined}
        color="text0"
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
      bg="press:accentSoft"
      onPress={onPress}
      role="button"
      tabIndex={0}
      aria-label={label}
    >
      {iconName && (
        <Ionicons
          name={iconName}
          size={18}
          color={destructive ? theme.statusOverdue.val : theme.text1.val}
        />
      )}
      <YStack flex={1} gap="0-5">
        <Text fontSize="4" color={`${destructive ? "statusOverdue" : "text0"}`}>{label}</Text>
        {subtitle && <Text fontSize="2" color="text1">{subtitle}</Text>}
      </YStack>
      <Ionicons name="chevron-forward" size={16} color={theme.text1.val} />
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
        <YStack bg="surface3" height={22} width="55%" rounded="2" />
        <YStack bg="surface3" height={14} width="35%" rounded="2" />
        <YStack bg="surface3" height={1} width="100%" my="2" />
        {Array.from({ length: rows }).map((_, i) => (
          <XStack key={i} justify="space-between" py="2">
            <YStack bg="surface3" height={14} width="30%" rounded="2" />
            <YStack bg="surface3" height={14} width="45%" rounded="2" />
          </XStack>
        ))}
      </YStack>
    );
  }

  return (
    <YStack gap="3" p="4">
      {Array.from({ length: rows }).map((_, i) => (
        <XStack key={i} items="center" gap="3" py="3" borderBottomWidth={0.5} borderBottomColor="surface3">
          <YStack height={14} flex={1} bg="surface3" rounded="2" />
          <YStack height={22} width={48} bg="surface3" rounded="10" />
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
      <Text fontSize="6" fontWeight="700" color="text0">{title}</Text>
      <Text color="text1" text="center">{message}</Text>
      <Button minH={44} onPress={onRetry}>Try again</Button>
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
      <Ionicons name={icon} size={48} color={theme.text1.val} />
      <Text fontSize="5" fontWeight="600" color="text0">{title}</Text>
      <Text color="text1" text="center" fontSize="4">{message}</Text>
      {actionLabel && onAction && (
        <Button bg="accentBase" minH={44} onPress={onAction}>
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
      borderTopColor="surface3"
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
    <ScrollRow>
      {options.map((option) => {
        const selected = option.key === selectedKey;
        const label = typeof option.count === 'number' ? `${option.label} ${option.count}` : option.label;
        return (
          <Button
            key={option.key}
            size="sm"
            rounded="10"
            px="3.5"
            py="2"
            minH={44}
            bg={`${selected ? "accentBase" : "surface1"}`}
            borderWidth={1}
            borderColor={selected ? 'accentBase' : 'surface3'}
            scale="press:0.98"
            onPress={() => onChange(option.key)}
            role="button"
            {...selectedState(selected)}
            aria-label={label}
          >
            <Button.Text color={`${selected ? "accentOnAccent" : "text0"}`}>{label}</Button.Text>
          </Button>
        );
      })}
    </ScrollRow>
  );
}

// ─── SearchField ─────────────────────────────────────────────────────────────

export function SearchField({
  value,
  onChangeText,
  placeholder,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
}) {
  const theme = useTheme();
  return (
    <XStack items="center" minH={44} pl="3" rounded="10" bg="surface1" borderWidth={1} borderColor="surface3">
      <Ionicons name="search-outline" size={18} color={theme.text1.val} />
      <Input
        flex={1}
        height={44}
        px="2"
        bg="transparent"
        borderWidth={0}
        color="text0"
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor="text1"
        aria-label={placeholder}
        autoCorrect={false}
        returnKeyType="search"
      />
      {value ? (
        <Pressable
          onPress={() => onChangeText('')}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
        >
          <Ionicons name="close-circle" size={18} color={theme.text1.val} />
        </Pressable>
      ) : null}
    </XStack>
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
    <YStack px="4" pt="3" pb="3" gap="2" borderBottomWidth={1} borderBottomColor="surface3">
      <XStack items="center" justify="space-between" gap="3">
        <YStack flex={1} gap="1">
          <XStack items="center" gap="2" flexWrap="wrap">
            {/* An explicit line height: a long title wraps beside the right action, and without one
                the two lines overlap on web, where Tamagui keeps the default token's smaller height. */}
            <Text fontSize={28} lineHeight="34px" fontWeight="700" letterSpacing={0}>{title}</Text>
            {status}
          </XStack>
          {subtitle && (
            <Text fontSize={13} color="text1" fontWeight="500">{subtitle}</Text>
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
      <Button variant="quiet" minH={44} onPress={onCancel}>Cancel</Button>
      <Text fontSize={17} fontWeight="700">{title}</Text>
      {onSave ? (
        <Button variant="quiet" minH={44} onPress={onSave} disabled={saving}>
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
      <Text fontSize="3" fontWeight="600" color="text0">{label}</Text>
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
      borderColor={`${selected ? "accentBase" : "surface3"}`}
      bg={`${selected ? "accentBase" : "surface1"}`}
      opacity="press:0.7"
      onPress={onPress}
      role="button"
      tabIndex={0}
      aria-label={subtitle ? `${label}, ${subtitle}` : label}
      {...selectedState(selected)}
    >
      <YStack flex={1}>
        <Text fontSize={15} fontWeight="600" color={`${selected ? "accentOnAccent" : "text0"}`}>{label}</Text>
        {subtitle ? (
          <Text fontSize={12} color={`${selected ? "accentOnAccent" : "text1"}`} mt="1">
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

// ─── DateField ───────────────────────────────────────────────────────────────

type DateFieldMode = 'date' | 'time';

const pad = (part: number) => String(part).padStart(2, '0');

// `new Date('2026-05-01')` reads the text as UTC and can land on the day before, so both directions
// go through local date parts.
function toLocalDate(value: string, mode: DateFieldMode): Date | undefined {
  const [first, second, third = 1] = value.split(mode === 'date' ? '-' : ':').map(Number);
  if (first === undefined || second === undefined || [first, second, third].some(Number.isNaN)) return undefined;
  if (mode === 'date') return new Date(first, second - 1, third);
  const time = new Date();
  time.setHours(first, second, 0, 0);
  return time;
}

function fromLocalDate(date: Date, mode: DateFieldMode): string {
  return mode === 'date'
    ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    : `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The phone's own date or time picker, and the browser's in the web preview. Use two for a date with a time. */
export function DateField({
  label,
  value,
  onChange,
  mode = 'date',
  min,
  max,
}: {
  label: string;
  /** `yyyy-mm-dd` for a date, `HH:mm` for a time, or an empty string while nothing is chosen. */
  value: string;
  onChange: (value: string) => void;
  mode?: DateFieldMode;
  min?: string;
  max?: string;
}) {
  const theme = useTheme();
  const scheme = useThemeName().startsWith('dark') ? 'dark' : 'light';
  const [open, setOpen] = useState(false);
  const selected = toLocalDate(value, mode);

  if (Platform.OS === 'web') {
    return React.createElement('input', {
      type: mode,
      value,
      min,
      max,
      'aria-label': label,
      onChange: (event: { target: { value: string } }) => onChange(event.target.value),
      style: {
        boxSizing: 'border-box',
        width: '100%',
        height: 44,
        padding: '0 13px',
        borderRadius: 9,
        border: `1px solid ${theme.surface3.val}`,
        background: theme.surface1.val,
        color: theme.text0.val,
        colorScheme: scheme,
        font: 'inherit',
        fontSize: 16,
      },
    });
  }

  const start = selected ?? (min ? toLocalDate(min, mode) : undefined) ?? new Date();
  const limits = {
    minimumDate: min ? toLocalDate(min, mode) : undefined,
    maximumDate: max ? toLocalDate(max, mode) : undefined,
  };
  const choose = (date: Date) => onChange(fromLocalDate(date, mode));
  const shown = selected
    ? new Intl.DateTimeFormat(undefined, mode === 'date'
      ? { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }
      : { hour: 'numeric', minute: '2-digit' }).format(selected)
    : `Choose a ${mode}`;

  const openPicker = () => {
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({ value: start, mode, ...limits, onValueChange: (_event, date) => choose(date) });
      return;
    }
    // The iPhone calendar reports only changes, so tapping the day it already shows would do nothing.
    if (!selected) choose(start);
    setOpen(!open);
  };

  return (
    <YStack rounded="3" borderWidth={1} borderColor={open ? 'accentBase' : 'surface3'} bg="surface1" overflow="hidden">
      <Pressable
        onPress={openPicker}
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${shown}`}
        style={{ minHeight: 44, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 10 }}
      >
        <Ionicons name={mode === 'date' ? 'calendar-outline' : 'time-outline'} size={18} color={theme.text1.val} />
        <Text fontSize="4" flex={1} color={selected ? 'text0' : 'text1'}>{shown}</Text>
      </Pressable>
      {open && (
        <DateTimePicker
          value={start}
          mode={mode}
          display={mode === 'date' ? 'inline' : 'spinner'}
          accentColor={theme.accentBase.val}
          themeVariant={scheme}
          {...limits}
          onValueChange={(_event, date) => choose(date)}
        />
      )}
    </YStack>
  );
}

// ─── SwipeableRow ────────────────────────────────────────────────────────────

const ROW_ACTION_TONES = {
  neutral: { bg: 'accentSoft', fg: 'text0' },
  positive: { bg: 'statusCompleteBg', fg: 'statusComplete' },
  danger: { bg: 'statusOverdueBg', fg: 'statusOverdue' },
} as const;

export type RowAction = {
  label: string;
  iconName: IoniconName;
  tone?: keyof typeof ROW_ACTION_TONES;
  onPress: () => void;
};

let openRow: SwipeableMethods | null = null;

/**
 * Swipe a list row left to show up to three actions. A swipe only reveals them; a tap runs one, so
 * scrolling a list can never delete or approve something. People who cannot swipe need the same
 * actions as visible buttons, normally on the screen the row opens.
 */
export function SwipeableRow({ actions, children }: { actions: RowAction[]; children: React.ReactNode }) {
  const theme = useTheme();
  const row = useRef<SwipeableMethods>(null);
  return (
    <ReanimatedSwipeable
      ref={row}
      friction={2}
      rightThreshold={40}
      overshootRight={false}
      onSwipeableWillOpen={() => {
        if (openRow !== row.current) openRow?.close();
        openRow = row.current;
      }}
      renderRightActions={() => (
        <XStack pl="2" gap="2">
          {actions.slice(0, 3).map(({ label, iconName, tone = 'neutral', onPress }) => (
            <YStack
              key={label}
              width={76}
              rounded="4"
              items="center"
              justify="center"
              gap="1"
              bg={ROW_ACTION_TONES[tone].bg}
              opacity="press:0.7"
              role="button"
              tabIndex={0}
              aria-label={label}
              onPress={() => {
                row.current?.close();
                onPress();
              }}
            >
              <Ionicons name={iconName} size={20} color={theme[ROW_ACTION_TONES[tone].fg].val} />
              <Text fontSize="1" fontWeight="600" color={ROW_ACTION_TONES[tone].fg}>{label}</Text>
            </YStack>
          ))}
        </XStack>
      )}
    >
      {children}
    </ReanimatedSwipeable>
  );
}

// ─── ConfirmDialog ───────────────────────────────────────────────────────────

/** Asks before something that cannot be undone. React Native's `Alert` does nothing on web, so the preview needs this. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  destructive = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  /** Marks a loss, such as deleting or discarding. Signing out is not one. */
  destructive?: boolean;
  onConfirm: () => void;
}) {
  const tone = destructive ? ROW_ACTION_TONES.danger : { bg: 'accentBase', fg: 'accentOnAccent' } as const;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay key="overlay" bg="rgba(0,0,0,0.5)" />
        <AlertDialog.Content
          key="content"
          width="88%"
          maxW={400}
          p="5"
          gap="3"
          rounded="6"
          bg="surface1"
          borderWidth={1}
          borderColor="surface3"
        >
          <AlertDialog.Title fontSize="6" lineHeight="24px" fontWeight="700" color="text0">{title}</AlertDialog.Title>
          <AlertDialog.Description fontSize="4" lineHeight="22px" color="text1">{message}</AlertDialog.Description>
          <XStack gap="2" mt="2">
            <AlertDialog.Cancel asChild>
              <Button flex={1} minH={44} variant="outlined" borderColor="surface3">{cancelLabel}</Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button flex={1} minH={44} bg={tone.bg} onPress={onConfirm}>
                <Button.Text color={tone.fg}>{confirmLabel}</Button.Text>
              </Button>
            </AlertDialog.Action>
          </XStack>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog>
  );
}
