/**
 * Tamagui v3 shared UI components — scaffolded at project creation.
 * Import from here. Never re-define inline in screen files.
 *
 * Usage:
 *   import { LoadingState, ErrorState, EmptyState, ScreenHeader,
 *            ModalHeader, BottomActionBar, FloatingActionButton, FilterChipRow, FormField, RowPick,
 *            StatusPill, StatTile, MetricPill, ScrollRow, ProgressBar, MediaCard, Hero,
 *            SectionHeader, AvatarInitials, AvatarGroup, InfoRow, ActionRow, SearchField, DateField,
 *            SwipeableRow, ConfirmDialog, BottomSheet, SelectSheet, SegmentedControl, SwitchRow,
 *            ToastBanner, KeyboardDoneBar, Stepper, OfflineBanner, TimelineItem,
 *            ListFooter, StickySectionHeader, PhotoViewer, StepIndicator, SelectionBar,
 *            Sparkline, BarStrip, ProgressRing, Gradient } from '@/components';
 */

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  InputAccessoryView,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  View as RNView,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import * as Haptics from 'expo-haptics';
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import ReanimatedSwipeable, { type SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, {
  Easing,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { AlertDialog, Portal, YStack, XStack, ZStack, Text, Button, Input, Spinner, useTheme, useThemeName } from 'tamagui';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { gradients, shadows, type GradientName } from '@/tokens';

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

// React Native has no `aria-pressed`, and browsers reject `aria-selected` on a button.
// Emit both `aria-selected` and `accessibilityState={{ selected }}` on native so VoiceOver,
// TalkBack, and static accessibility checks all detect selected segments and chips.
const selectedState = (selected: boolean) =>
  Platform.OS === 'web'
    ? { 'aria-pressed': selected }
    : { 'aria-selected': selected, accessibilityState: { selected } };

// Tracks whether a child (such as `SelectSheet`) is already mounted inside a `BottomSheet` Modal,
// preventing nested React Native `<Modal>` stacks that silently freeze on iOS UIKit.
const BottomSheetContext = createContext(false);

type PhotoOverlayPayload = {
  owner: symbol;
  uri: string;
  title?: string;
  caption?: string;
  onClose: () => void;
};

type SetPhotoOverlay = React.Dispatch<React.SetStateAction<PhotoOverlayPayload | null>>;

// Allows a `PhotoViewer` nested inside a `BottomSheet` to mount directly inside that sheet's own
// native `<Modal>` window & `GestureHandlerRootView` (above the sheet, never hidden behind it).
const BottomSheetPhotoOverlayContext = createContext<SetPhotoOverlay | null>(null);

/** Subtle native tactile confirmation on iOS/Android; no-op on web or when hardware haptics are unavailable. */
function triggerHaptic(kind: 'selection' | 'light' | 'success' = 'selection') {
  if (Platform.OS === 'web') return;
  try {
    if (kind === 'selection') {
      void Haptics.selectionAsync().catch(() => {});
    } else if (kind === 'light') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    } else {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }
  } catch {
    // Never block interaction if the host simulator/device lacks a haptic engine.
  }
}

// ─── Gradient ────────────────────────────────────────────────────────────────

export function Gradient({
  name,
  style,
  horizontal = false,
  start,
  end,
  children,
}: {
  name: GradientName;
  style?: object;
  horizontal?: boolean;
  start?: { x: number; y: number };
  end?: { x: number; y: number };
  children?: React.ReactNode;
}) {
  const resolvedStart = start ?? (horizontal ? { x: 0, y: 0.5 } : { x: 0, y: 0 });
  const resolvedEnd = end ?? (horizontal ? { x: 1, y: 0.5 } : { x: 0, y: 1 });
  return (
    <LinearGradient
      colors={[...gradients[name]]}
      start={resolvedStart}
      end={resolvedEnd}
      style={[{ borderRadius: 12 }, style]}
    >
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
      <Text fontSize="1" fontWeight="600" color={s.text} dynamicTypeRamp="caption1" maxFontSizeMultiplier={1.5}>
        {label ?? s.label}
      </Text>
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
  onPress,
}: {
  label: string;
  value: string | number;
  trend?: string;
  trendUp?: boolean;
  iconName?: IoniconName;
  onPress?: () => void;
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
      transition={onPress ? 'quicker' : undefined}
      scale={onPress ? 'press:0.98' : undefined}
      onPress={onPress}
      role={onPress ? 'button' : undefined}
      tabIndex={onPress ? 0 : undefined}
      {...shadows.sm}
      aria-label={`${label}: ${value}${trend ? ', trend ' + trend : ''}`}
    >
      <XStack items="center" gap="1.5">
        {iconName && <Ionicons name={iconName} size={14} color={theme.text1.val} />}
        <Text fontSize="2" color="text1" flex={1} numberOfLines={2}>{label}</Text>
      </XStack>
      <Text fontSize="8" fontWeight="700" color="text0" style={{ fontVariant: ['tabular-nums'] }}>
        {String(value)}
      </Text>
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
      transition={onPress ? 'quicker' : undefined}
      scale="press:0.97"
      onPress={onPress ? () => { triggerHaptic('selection'); onPress(); } : undefined}
      role={onPress ? 'button' : undefined}
      tabIndex={onPress ? 0 : undefined}
      {...(onPress ? selectedState(selected) : null)}
      aria-label={`${count} ${label}`}
    >
      {!selected && (
        <YStack
          width={7}
          height={7}
          rounded={4}
          bg={METRIC_DOT_COLORS[tone]}
        />
      )}
      <Text
        fontSize="3"
        fontWeight="700"
        color={selected ? 'accentOnAccent' : 'text0'}
        dynamicTypeRamp="caption1"
        maxFontSizeMultiplier={1.5}
        style={{ fontVariant: ['tabular-nums'] }}
      >
        {String(count)}
      </Text>
      <Text
        fontSize="3"
        fontWeight="500"
        color={selected ? 'accentOnAccent' : 'text1'}
        dynamicTypeRamp="caption1"
        maxFontSizeMultiplier={1.5}
      >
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
  const theme = useTheme();
  const reducedMotion = useReducedMotion();
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  const color = onAccent ? 'accentOnAccent' : 'accentBase';
  const fill = useSharedValue(Platform.OS === 'web' || reducedMotion ? percent : 0);

  useEffect(() => {
    if (Platform.OS === 'web' || reducedMotion) {
      fill.value = percent;
      return;
    }
    fill.value = withTiming(percent, { duration: 340, easing: Easing.out(Easing.cubic) });
    return () => cancelAnimation(fill);
  }, [fill, percent, reducedMotion]);

  const fillStyle = useAnimatedStyle(() => ({
    width: `${fill.value}%`,
  }));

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
      {Platform.OS === 'web' || reducedMotion ? (
        /* Explicit height={8} and position="relative": percentage height inside a column stack collapses to 0px on web. */
        <YStack position="relative" height={8} width={`${percent}%`} rounded={4} bg={color} />
      ) : (
        <Animated.View
          style={[
            { position: 'relative', height: 8, borderRadius: 4, backgroundColor: theme[color].val },
            fillStyle,
          ]}
        />
      )}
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
      transition={onPress ? 'quicker' : undefined}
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
            style={{ width: '100%', height: imageHeight }}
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
        <Text fontFamily="heading" fontSize="4" fontWeight="700" color="text0" text="left" numberOfLines={2}>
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
          <YStack gap="1" flex={1} minW={0}>
            {eyebrow && (
              <Text fontSize="1" fontWeight="700" color={fg} text="left" numberOfLines={2} dynamicTypeRamp="caption1">
                {eyebrow.toUpperCase()}
              </Text>
            )}
            <Text fontFamily="heading" fontSize="6" fontWeight="700" color={fg} text="left" numberOfLines={3} dynamicTypeRamp="title3">
              {title}
            </Text>
          </YStack>
        </XStack>
        {action && (
          <Button
            size="sm"
            minH={44}
            maxW="100%"
            px="3.5"
            py="2"
            rounded="10"
            bg={variant === 'card' ? 'surface1' : 'transparent'}
            borderColor={variant === 'card' ? 'surface1' : 'rgba(255,255,255,0.7)'}
            borderWidth={1.5}
            variant={variant === 'card' ? undefined : 'quiet'}
            transition="quicker"
            scale="press:0.97"
            onPress={action.onPress}
          >
            <XStack items="center" gap="1.5" maxW="100%">
              {action.iconName && (
                <Ionicons name={action.iconName} size={16} color={variant === 'card' ? theme.accentDeep.val : 'white'} />
              )}
              <Button.Text fontWeight="600" color={variant === 'card' ? 'accentDeep' : 'white'} shrink={1} numberOfLines={2}>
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
    <XStack items="center" justify="space-between" gap="2" flexWrap="wrap" mb="2">
      <Text fontFamily="heading" fontSize="5" fontWeight="600" color="text0" shrink={1} dynamicTypeRamp="title2">
        {title}
      </Text>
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
  imageUri,
  size = 'md',
  statusDot,
}: {
  name: string;
  imageUri?: string;
  size?: 'sm' | 'md' | 'lg';
  statusDot?: 'online' | 'away' | 'offline';
}) {
  const dim = { sm: 28, md: 36, lg: 48 }[size];
  const fontSizes = { sm: '1', md: '2', lg: '4' } as const;
  const fontSize = fontSizes[size];
  const initials = name.split(' ').filter(Boolean).map(word => word[0]).slice(0, 2).join('').toUpperCase();
  const dotColors = { online: 'statusComplete', away: 'statusPending', offline: 'statusDraft' } as const;
  const [failedUri, setFailedUri] = useState<string | undefined>(undefined);
  const showImage = Boolean(imageUri) && failedUri !== imageUri;

  return (
    <ZStack width={dim} height={dim}>
      <YStack
        width={dim}
        height={dim}
        rounded={dim / 2}
        bg="accentSoft"
        overflow="hidden"
        items="center"
        justify="center"
        aria-label={name}
      >
        {showImage ? (
          <Image
            source={{ uri: imageUri }}
            style={{ width: dim, height: dim }}
            contentFit="cover"
            alt={name}
            accessibilityLabel={name}
            onError={() => setFailedUri(imageUri)}
          />
        ) : (
          // Cap initials inside the fixed circular avatar so AX5 never slices "RK" against overflow="hidden".
          <Text fontSize={fontSize} fontWeight="600" color="text0" maxFontSizeMultiplier={1.15}>
            {initials}
          </Text>
        )}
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
  // Let short values hug the right edge instead of clamping both sides to 50% width,
  // so labels stay on one clean line beside short values.
  return (
    <XStack justify="space-between" gap="3" py="2.5" minH={44} items="center">
      <Text color="text1" fontSize="4" shrink={1} numberOfLines={1}>{label}</Text>
      <Text
        fontSize="4"
        fontWeight="500"
        fontFamily={mono ? 'mono' : undefined}
        color="text0"
        text="right"
        shrink={0}
        maxW="60%"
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
  badge,
  rightElement,
  onPress,
  destructive,
}: {
  iconName?: IoniconName;
  label: string;
  subtitle?: string;
  badge?: string | number;
  rightElement?: React.ReactNode;
  onPress: () => void;
  destructive?: boolean;
}) {
  const theme = useTheme();

  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: theme.accentSoft.val }}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({
        backgroundColor: theme.surface1.val,
        opacity: Platform.OS === 'android' ? 1 : pressed ? 0.72 : 1,
      })}
    >
      <XStack items="center" gap="3" py="3" px="4" minH={48}>
        {iconName && (
          <Ionicons
            name={iconName}
            size={18}
            color={destructive ? theme.statusOverdue.val : theme.text1.val}
          />
        )}
        <YStack flex={1} gap="0-5" minW={0}>
          <Text fontSize="4" text="left" color={`${destructive ? "statusOverdue" : "text0"}`} numberOfLines={1}>
            {label}
          </Text>
          {subtitle && <Text fontSize="2" text="left" color="text1" numberOfLines={2}>{subtitle}</Text>}
        </YStack>
        {badge !== undefined && (
          <YStack px="2" py="0.5" rounded="10" bg="accentSoft">
            <Text fontSize="1" fontWeight="600" color="text0" style={{ fontVariant: ['tabular-nums'] }}>
              {String(badge)}
            </Text>
          </YStack>
        )}
        {rightElement ?? <Ionicons name="chevron-forward" size={16} color={theme.text1.val} />}
      </XStack>
    </Pressable>
  );
}

// ─── LoadingState ────────────────────────────────────────────────────────────

function useShimmerStyle() {
  const reducedMotion = useReducedMotion();
  const opacity = useSharedValue(reducedMotion ? 0.7 : 0.45);

  useEffect(() => {
    if (reducedMotion) {
      opacity.value = 0.7;
      return;
    }
    opacity.value = withRepeat(
      withSequence(
        withTiming(0.95, { duration: 680, easing: Easing.inOut(Easing.ease) }),
        withTiming(0.45, { duration: 680, easing: Easing.inOut(Easing.ease) }),
      ),
      -1,
      false,
    );
    return () => cancelAnimation(opacity);
  }, [opacity, reducedMotion]);

  return useAnimatedStyle(() => ({
    opacity: opacity.value,
  }));
}

export function LoadingState({
  rows = 6,
  variant = 'list',
}: {
  rows?: number;
  variant?: 'list' | 'detail' | 'form';
}) {
  const theme = useTheme();
  const shimmerStyle = useShimmerStyle();
  const block = (width: number | `${number}%`, height: number, borderRadius = 6) => (
    <Animated.View
      style={[
        {
          width,
          height,
          borderRadius,
          backgroundColor: theme.surface3.val,
        },
        shimmerStyle,
      ]}
    />
  );

  if (variant === 'detail') {
    return (
      <YStack flex={1} gap="3" p="4" aria-label="Loading details">
        {block('55%', 24, 6)}
        {block('35%', 14, 6)}
        <YStack bg="surface3" height={1} width="100%" my="2" />
        {Array.from({ length: rows }).map((_, i) => (
          <XStack key={i} justify="space-between" items="center" py="2">
            {block('30%', 14, 6)}
            {block('45%', 14, 6)}
          </XStack>
        ))}
      </YStack>
    );
  }

  if (variant === 'form') {
    return (
      <YStack flex={1} gap="4" p="4" aria-label="Loading form">
        {Array.from({ length: Math.min(rows, 5) }).map((_, i) => (
          <YStack key={i} gap="2">
            {block('32%', 13, 5)}
            {block('100%', 46, 10)}
          </YStack>
        ))}
        <YStack mt="2">{block('100%', 48, 12)}</YStack>
      </YStack>
    );
  }

  return (
    <YStack gap="3" p="4" aria-label="Loading list">
      {Array.from({ length: rows }).map((_, i) => (
        <XStack key={i} items="center" gap="3" py="3" borderBottomWidth={0.5} borderBottomColor="surface3">
          <YStack flex={1} gap="2">
            {block(i % 2 === 0 ? '72%' : '58%', 15, 6)}
            {block('42%', 12, 5)}
          </YStack>
          {block(56, 24, 12)}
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
      <Text fontFamily="heading" fontSize="6" fontWeight="700" color="text0" text="center">{title}</Text>
      <Text color="text1" text="center">{message}</Text>
      <Button bg="accentBase" minH={44} px="5" rounded="10" transition="quicker" scale="press:0.97" onPress={onRetry}>
        <Button.Text color="accentOnAccent" fontWeight="600">Try again</Button.Text>
      </Button>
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
    <YStack width="100%" items="center" justify="center" py="6" px="4" gap="3">
      <Ionicons name={icon} size={44} color={theme.text1.val} />
      <Text fontFamily="heading" fontSize="5" fontWeight="600" color="text0" text="center">{title}</Text>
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
      height={extended ? undefined : 56}
      minH={56}
      px={extended ? '4' : 0}
      py={extended ? '2.5' : 0}
      rounded="10"
      bg="accentBase"
      {...shadows.lg}
      transition="quicker"
      scale="press:0.96"
      onPress={() => { triggerHaptic('light'); onPress(); }}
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
            transition="quicker"
            scale="press:0.98"
            onPress={() => { triggerHaptic('selection'); onChange(option.key); }}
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
  trailingAction,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  /** Optional inline icon button inside the pill (e.g., barcode scan, voice, or filter). */
  trailingAction?: React.ReactNode;
}) {
  const theme = useTheme();
  return (
    <XStack
      items="center"
      minH={44}
      pl="3"
      pr={trailingAction && !value ? '1.5' : '1'}
      rounded="10"
      bg="surface1"
      borderWidth={1}
      borderColor="surface3"
    >
      <Ionicons name="search-outline" size={18} color={theme.text1.val} />
      <Input
        flex={1}
        minH={44}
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
      {trailingAction}
    </XStack>
  );
}

// ─── ScreenHeader ────────────────────────────────────────────────────────────

export type ScreenHeaderVariant = 'large' | 'compact' | 'context' | 'search';

export function ScreenHeader({
  title,
  eyebrow,
  subtitle,
  variant,
  bordered = false,
  onBack,
  backLabel = 'Back',
  contextIcon = 'location-outline',
  onContextPress,
  searchValue,
  onSearchChange,
  searchPlaceholder,
  searchTrailingAction,
  status,
  meta,
  rightAction,
  children,
}: {
  title: string;
  /** Small uppercase kicker rendered above the title (e.g., date, shift, or section context). */
  eyebrow?: string;
  subtitle?: string;
  /**
   * Standard iOS HIG & Android Material 3 header shapes:
   * - `large`: borderless scrolling Large Title (default for tab roots)
   * - `compact`: single-row 44–52pt navigation bar (default whenever `onBack` is provided)
   * - `context`: compact single-row workspace/location/site switcher for Home screens
   * - `search`: search-first pill top bar for catalog/directory/browse Home screens
   */
  variant?: ScreenHeaderVariant;
  /** Opt-in hairline divider under the header; defaults to `false` (borderless at scroll y = 0). */
  bordered?: boolean;
  /** Renders a platform-native back arrow (`chevron-back` on iOS, `arrow-back` on Android) on the same row. */
  onBack?: () => void;
  backLabel?: string;
  /** Leading Ionicon for `variant="context"`. */
  contextIcon?: IoniconName;
  /** Makes the `variant="context"` label a tappable switcher with a chevron caret. */
  onContextPress?: () => void;
  searchValue?: string;
  onSearchChange?: (text: string) => void;
  searchPlaceholder?: string;
  searchTrailingAction?: React.ReactNode;
  status?: React.ReactNode;
  meta?: React.ReactNode;
  rightAction?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const theme = useTheme();
  const isAndroid = Platform.OS === 'android';
  const resolvedVariant: ScreenHeaderVariant = variant ?? (onBack ? 'compact' : 'large');
  const borderProps = bordered ? { borderBottomWidth: 1, borderBottomColor: 'surface3' as const } : {};

  if (resolvedVariant === 'compact') {
    const showRightSpacer = Boolean(onBack) && !rightAction && !isAndroid;
    return (
      <YStack px={isAndroid ? '3' : '4'} pt="2" pb="2.5" gap="2" {...borderProps}>
        <XStack items="center" justify="space-between" gap="2" minH={44}>
          {onBack ? (
            <Pressable
              onPress={() => { triggerHaptic('light'); onBack(); }}
              accessibilityRole="button"
              accessibilityLabel={backLabel}
              android_ripple={{ color: theme.accentSoft.val, borderless: true, radius: 22 }}
              style={({ pressed }) => ({
                width: 44,
                height: 44,
                borderRadius: 22,
                alignItems: 'center',
                justifyContent: 'center',
                marginLeft: -8,
                opacity: pressed ? 0.65 : 1,
              })}
            >
              <Ionicons name={isAndroid ? 'arrow-back' : 'chevron-back'} size={24} color={theme.text0.val} />
            </Pressable>
          ) : null}
          <YStack flex={1} minW={0} items={isAndroid || !onBack ? 'flex-start' : 'center'} gap="0.5">
            <XStack items="center" gap="2" maxW="100%">
              {/* Omit lineHeight on single-line titles so CoreText / StaticLayout size naturally across fonts & scripts. */}
              <Text
                fontFamily="heading"
                fontSize={isAndroid ? 20 : 17}
                fontWeight={isAndroid ? '600' : '700'}
                letterSpacing={isAndroid ? -0.3 : -0.2}
                color="text0"
                shrink={1}
                numberOfLines={1}
                dynamicTypeRamp="headline"
                maxFontSizeMultiplier={1.5}
                text={isAndroid || !onBack ? 'left' : 'center'}
              >
                {title}
              </Text>
              {status}
            </XStack>
            {subtitle ? (
              <Text
                fontSize={12}
                color="text1"
                fontWeight="500"
                numberOfLines={1}
                dynamicTypeRamp="caption1"
                maxFontSizeMultiplier={1.5}
                text={isAndroid || !onBack ? 'left' : 'center'}
              >
                {subtitle}
              </Text>
            ) : null}
          </YStack>
          {rightAction ?? (showRightSpacer ? <YStack width={36} /> : null)}
        </XStack>
        {meta}
        {children}
      </YStack>
    );
  }

  if (resolvedVariant === 'context') {
    const contextBody = (
      <XStack items="center" gap="2.5" minH={44} flex={1} minW={0}>
        <YStack
          width={36}
          height={36}
          rounded="3"
          bg="accentBase"
          items="center"
          justify="center"
          shrink={0}
        >
          <Ionicons name={contextIcon} size={18} color={theme.accentOnAccent.val} />
        </YStack>
        <YStack flex={1} minW={0} gap="0.5" items="flex-start">
          {eyebrow ? (
            <Text
              fontSize={11}
              fontWeight="700"
              color="text1"
              letterSpacing={0.6}
              maxW="100%"
              numberOfLines={1}
              dynamicTypeRamp="caption1"
              maxFontSizeMultiplier={1.5}
              text="left"
            >
              {eyebrow.toUpperCase()}
            </Text>
          ) : null}
          {/* Bound row width and allow title to shrink so long names ellipsize cleanly before the caret and right actions. */}
          <XStack items="center" gap="1" maxW="100%" minW={0}>
            <Text
              fontFamily="heading"
              fontSize={16}
              fontWeight="700"
              letterSpacing={-0.2}
              color="text0"
              shrink={1}
              numberOfLines={1}
              dynamicTypeRamp="headline"
              maxFontSizeMultiplier={1.5}
              text="left"
            >
              {title}
            </Text>
            {onContextPress ? (
              <Ionicons name="chevron-down" size={16} color={theme.text1.val} />
            ) : null}
          </XStack>
          {subtitle ? (
            <Text
              fontSize={12}
              color="text1"
              fontWeight="500"
              maxW="100%"
              numberOfLines={1}
              dynamicTypeRamp="caption1"
              maxFontSizeMultiplier={1.5}
              text="left"
            >
              {subtitle}
            </Text>
          ) : null}
        </YStack>
      </XStack>
    );

    return (
      <YStack px="4" pt="2.5" pb="2" gap="2" {...borderProps}>
        <XStack items="center" justify="space-between" gap="3">
          {onContextPress ? (
            <Pressable
              onPress={() => { triggerHaptic('selection'); onContextPress(); }}
              accessibilityRole="button"
              accessibilityLabel={`Switch context: ${title}`}
              style={({ pressed }) => ({ flex: 1, minWidth: 0, opacity: pressed ? 0.72 : 1 })}
            >
              {contextBody}
            </Pressable>
          ) : (
            contextBody
          )}
          {(status || rightAction) ? (
            <XStack items="center" gap="2" shrink={0}>
              {status}
              {rightAction}
            </XStack>
          ) : null}
        </XStack>
        {meta}
        {children}
      </YStack>
    );
  }

  if (resolvedVariant === 'search') {
    return (
      <YStack px="4" pt="2.5" pb="2" gap="2" {...borderProps}>
        <XStack items="center" gap="2.5">
          <YStack flex={1} minW={0}>
            <SearchField
              value={searchValue ?? ''}
              onChangeText={onSearchChange ?? (() => {})}
              placeholder={searchPlaceholder ?? title}
              trailingAction={searchTrailingAction}
            />
          </YStack>
          {rightAction}
        </XStack>
        {meta}
        {children}
      </YStack>
    );
  }

  // Default `large`: Apple HIG & Material 3 borderless scrolling Large Title.
  return (
    <YStack px="4" pt="3" pb="2.5" gap="2" {...borderProps}>
      <XStack items="center" justify="space-between" gap="3">
        <YStack flex={1} minW={0} gap="1">
          {eyebrow ? (
            <Text fontSize={11} fontWeight="700" color="text1" letterSpacing={0.8} numberOfLines={1}>
              {eyebrow.toUpperCase()}
            </Text>
          ) : null}
          <XStack items="center" gap="2" flexWrap="wrap">
            {/* Paired pixel line height (>= 1.25x) prevents multi-line title collisions while dynamicTypeRamp applies Apple's gentler largeTitle curve on iOS. */}
            <Text
              fontFamily="heading"
              fontSize={isAndroid ? 28 : 32}
              lineHeight={isAndroid ? '36px' : '40px'}
              fontWeight="700"
              letterSpacing={-0.6}
              color="text0"
              dynamicTypeRamp="largeTitle"
            >
              {title}
            </Text>
            {status}
          </XStack>
          {subtitle ? (
            <Text fontSize={13} color="text1" fontWeight="500" dynamicTypeRamp="subheadline">{subtitle}</Text>
          ) : null}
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
  savingLabel = 'Saving…',
  saving = false,
}: {
  title: string;
  onCancel: () => void;
  onSave?: () => void;
  saveLabel?: string;
  savingLabel?: string;
  saving?: boolean;
}) {
  const theme = useTheme();
  const isAndroid = Platform.OS === 'android';
  return (
    <XStack
      px={isAndroid ? '3' : '4'}
      pt="4"
      pb="3"
      bg="surface1"
      borderBottomWidth={1}
      borderBottomColor="surface3"
      items="center"
      justify="space-between"
      gap="2"
    >
      {isAndroid ? (
        <Button
          variant="quiet"
          width={44}
          height={44}
          px={0}
          rounded={22}
          onPress={onCancel}
          disabled={saving}
          aria-label="Close"
          icon={<Ionicons name="close" size={22} color={theme.text0.val} />}
        />
      ) : (
        <Button variant="quiet" minH={44} onPress={onCancel} disabled={saving}>
          <Button.Text color="text1">Cancel</Button.Text>
        </Button>
      )}
      <Text
        fontFamily="heading"
        fontSize={isAndroid ? 19 : 17}
        fontWeight="700"
        color="text0"
        numberOfLines={1}
        dynamicTypeRamp="headline"
        maxFontSizeMultiplier={1.5}
        flex={1}
        text={isAndroid ? 'left' : 'center'}
      >
        {title}
      </Text>
      {onSave ? (
        <Button variant="quiet" minH={44} onPress={onSave} disabled={saving}>
          <XStack items="center" gap="1.5">
            {saving && <Spinner size="small" color={theme.accentDeep.val} />}
            <Button.Text fontWeight="600" color="accentDeep">
              {saving ? savingLabel : saveLabel}
            </Button.Text>
          </XStack>
        </Button>
      ) : isAndroid ? null : (
        <YStack width={56} />
      )}
    </XStack>
  );
}

// ─── FormField ───────────────────────────────────────────────────────────────

export function FormField({
  label,
  required = false,
  error,
  helperText,
  children,
}: {
  label: string;
  required?: boolean;
  error?: string;
  helperText?: string;
  children: React.ReactNode;
}) {
  return (
    <YStack gap="1.5">
      <XStack items="center" gap="1">
        <Text fontSize="3" fontWeight="600" color="text0">{label}</Text>
        {required && <Text fontSize="3" fontWeight="700" color="statusOverdue" aria-label="required">*</Text>}
      </XStack>
      {children}
      {error ? (
        <Text fontSize="2" color="statusOverdue" role="alert">{error}</Text>
      ) : helperText ? (
        <Text fontSize="2" color="text1">{helperText}</Text>
      ) : null}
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
    <Pressable
      onPress={() => { triggerHaptic('selection'); onPress(); }}
      android_ripple={{ color: selected ? 'rgba(255,255,255,0.2)' : theme.accentSoft.val }}
      accessibilityRole="button"
      accessibilityLabel={subtitle ? `${label}, ${subtitle}` : label}
      accessibilityState={{ selected }}
      style={({ pressed }) => ({
        borderRadius: 10,
        overflow: 'hidden',
        opacity: Platform.OS === 'android' ? 1 : pressed ? 0.72 : 1,
      })}
    >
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
        {...selectedState(selected)}
      >
        <YStack flex={1} minW={0}>
          <Text fontSize={15} fontWeight="600" text="left" color={`${selected ? "accentOnAccent" : "text0"}`}>
            {label}
          </Text>
          {subtitle ? (
            <Text fontSize={12} text="left" color={`${selected ? "accentOnAccent" : "text1"}`} mt="1">
              {subtitle}
            </Text>
          ) : null}
        </YStack>
        {selected && (
          <Ionicons name="checkmark-circle" size={20} color={theme.accentOnAccent.val} />
        )}
      </XStack>
    </Pressable>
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
  clearable = false,
}: {
  label: string;
  /** `yyyy-mm-dd` for a date, `HH:mm` for a time, or an empty string while nothing is chosen. */
  value: string;
  onChange: (value: string) => void;
  mode?: DateFieldMode;
  min?: string;
  max?: string;
  clearable?: boolean;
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
        minHeight: 44,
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
  const choose = (date?: Date) => {
    if (!date) return;
    triggerHaptic('selection');
    onChange(fromLocalDate(date, mode));
  };
  const shown = selected
    ? new Intl.DateTimeFormat(undefined, mode === 'date'
      ? { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }
      : { hour: 'numeric', minute: '2-digit' }).format(selected)
    : `Choose a ${mode}`;

  const openPicker = () => {
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({
        value: start,
        mode,
        ...limits,
        onValueChange: (_event, date) => choose(date),
        onDismiss: () => {},
      });
      return;
    }
    // The iPhone calendar reports only changes, so tapping the day it already shows would do nothing.
    if (!selected) choose(start);
    setOpen(!open);
  };

  return (
    <YStack rounded="3" borderWidth={1} borderColor={open ? 'accentBase' : 'surface3'} bg="surface1" overflow="hidden">
      <XStack items="center">
        <Pressable
          onPress={openPicker}
          android_ripple={{ color: theme.accentSoft.val }}
          accessibilityRole="button"
          accessibilityLabel={`${label}, ${shown}`}
          style={{ flex: 1, minHeight: 44, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 10 }}
        >
          <Ionicons name={mode === 'date' ? 'calendar-outline' : 'time-outline'} size={18} color={theme.text1.val} />
          <Text fontSize="4" text="left" flex={1} color={selected ? 'text0' : 'text1'}>{shown}</Text>
        </Pressable>
        {clearable && selected ? (
          <Pressable
            onPress={() => { triggerHaptic('selection'); onChange(''); setOpen(false); }}
            accessibilityRole="button"
            accessibilityLabel={`Clear ${label}`}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <Ionicons name="close-circle" size={18} color={theme.text1.val} />
          </Pressable>
        ) : null}
      </XStack>
      {open && (
        <YStack borderTopWidth={1} borderTopColor="surface3">
          <DateTimePicker
            value={start}
            mode={mode}
            display={mode === 'date' ? 'inline' : 'spinner'}
            accentColor={theme.accentBase.val}
            themeVariant={scheme}
            {...limits}
            onValueChange={(_event, date) => choose(date)}
          />
          <XStack justify="flex-end" px="3" pb="2">
            <Button variant="quiet" minH={44} px="3" onPress={() => setOpen(false)}>
              <Button.Text fontWeight="600" color="accentDeep">Done</Button.Text>
            </Button>
          </XStack>
        </YStack>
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
        triggerHaptic('light');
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
  loading = false,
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
  loading?: boolean;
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
          <AlertDialog.Title fontSize="6" lineHeight="25px" fontWeight="700" color="text0" dynamicTypeRamp="title3">{title}</AlertDialog.Title>
          <AlertDialog.Description fontSize="4" lineHeight="23px" color="text1" dynamicTypeRamp="body">{message}</AlertDialog.Description>
          <XStack gap="2" mt="2">
            <AlertDialog.Cancel asChild>
              <Button flex={1} minH={44} variant="outlined" borderColor="surface3" disabled={loading}>
                {cancelLabel}
              </Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button flex={1} minH={44} bg={tone.bg} onPress={onConfirm} disabled={loading}>
                <Button.Text color={tone.fg}>{loading ? 'Working…' : confirmLabel}</Button.Text>
              </Button>
            </AlertDialog.Action>
          </XStack>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog>
  );
}

// ─── AvatarGroup ─────────────────────────────────────────────────────────────

export function AvatarGroup({
  people,
  max = 4,
  size = 'sm',
}: {
  people: Array<{ name: string; imageUri?: string }>;
  max?: number;
  size?: 'sm' | 'md';
}) {
  const visible = people.slice(0, max);
  const overflow = Math.max(0, people.length - visible.length);
  const dim = size === 'sm' ? 28 : 36;
  const overlap = Math.round(dim * 0.28);

  return (
    <XStack items="center" aria-label={people.map((p) => p.name).join(', ')}>
      {visible.map((person, index) => (
        <YStack
          key={`${person.name}-${index}`}
          style={{ marginLeft: index === 0 ? 0 : -overlap }}
          rounded={dim / 2}
          borderWidth={2}
          borderColor="surface1"
        >
          <AvatarInitials name={person.name} imageUri={person.imageUri} size={size} />
        </YStack>
      ))}
      {overflow > 0 && (
        <YStack
          style={{ marginLeft: -overlap }}
          width={dim}
          height={dim}
          rounded={dim / 2}
          bg="surface3"
          borderWidth={2}
          borderColor="surface1"
          items="center"
          justify="center"
        >
          <Text fontSize="1" fontWeight="700" color="text0" style={{ fontVariant: ['tabular-nums'] }}>
            +{overflow}
          </Text>
        </YStack>
      )}
    </XStack>
  );
}

// ─── BottomSheet ─────────────────────────────────────────────────────────────

const SHEET_DISMISS_DISTANCE = 100;
const SHEET_DISMISS_VELOCITY = 700;

/**
 * Interactive bottom sheet for filters, quick actions, and pickers. On iOS/Android uses
 * `react-native-reanimated` + `Gesture.Pan()` for UI-thread spring presentation, independent
 * backdrop dimming, and swipe-down-to-dismiss; on web uses a clean fade fallback with no pan
 * conflict against browser scroll. Provides `BottomSheetContext` so nested `SelectSheet` pickers
 * render inline instead of stacking a second RN `<Modal>` (which freezes on iOS UIKit).
 */
export function BottomSheet({
  open,
  onOpenChange,
  title,
  subtitle,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const hiddenOffset = Math.max(480, Math.round(windowHeight * 0.9));
  const reducedMotion = useReducedMotion();
  // Separate presentation state lets controlled `open={false}` transitions play their exit
  // animation cleanly before hiding the native `<Modal>`, while never hiding the sheet if the
  // parent keeps `open={true}` (for example while showing a dirty-form discard dialog).
  const [mounted, setMounted] = useState(open);
  const mountedRef = useRef(open);
  mountedRef.current = mounted;
  const openRef = useRef(open);
  openRef.current = open;
  const [photoOverlay, setPhotoOverlay] = useState<PhotoOverlayPayload | null>(null);
  const isClosing = useSharedValue(false);
  const translateY = useSharedValue(Platform.OS === 'web' || reducedMotion ? 0 : hiddenOffset);
  const backdropOpacity = useSharedValue(Platform.OS === 'web' || reducedMotion ? 1 : 0);

  const finishClose = useCallback(() => {
    setMounted(false);
    setPhotoOverlay(null);
  }, []);

  const requestClose = useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  // Android Back while a Modal is open fires `Modal.onRequestClose` (not `BackHandler`), so
  // route Back to any active nested `PhotoViewer` first before asking the sheet to close.
  const handleRequestClose = useCallback(() => {
    if (photoOverlay) {
      photoOverlay.onClose();
      return;
    }
    requestClose();
  }, [photoOverlay, requestClose]);

  const requestDragDismiss = useCallback(() => {
    onOpenChange(false);
    // If the parent declines dismissal (keeps `open={true}`), snap the dragged sheet back smoothly.
    requestAnimationFrame(() => {
      if (openRef.current) {
        isClosing.value = false;
        backdropOpacity.value = withTiming(1, { duration: 160 });
        translateY.value = withSpring(0, { damping: 24, stiffness: 300, mass: 0.9 });
      }
    });
  }, [backdropOpacity, isClosing, onOpenChange, translateY]);

  useEffect(() => {
    if (open) {
      isClosing.value = false;
      setMounted(true);
      if (Platform.OS === 'web' || reducedMotion) {
        translateY.value = 0;
        backdropOpacity.value = 1;
        return undefined;
      }
      translateY.value = hiddenOffset;
      backdropOpacity.value = 0;
      backdropOpacity.value = withTiming(1, { duration: 200 });
      translateY.value = withSpring(0, { damping: 24, stiffness: 280, mass: 0.9 });
      return () => {
        cancelAnimation(translateY);
        cancelAnimation(backdropOpacity);
      };
    }

    // Parent accepted dismissal (`open` is now false): animate smoothly out before hiding Modal.
    if (!mountedRef.current) {
      isClosing.value = false;
      return undefined;
    }
    if (Platform.OS === 'web' || reducedMotion) {
      finishClose();
      return undefined;
    }
    isClosing.value = true;
    backdropOpacity.value = withTiming(0, { duration: 160 });
    translateY.value = withTiming(hiddenOffset, { duration: 180, easing: Easing.in(Easing.cubic) }, (finished) => {
      if (finished) runOnJS(finishClose)();
      else isClosing.value = false;
    });
    return () => {
      cancelAnimation(translateY);
      cancelAnimation(backdropOpacity);
    };
  }, [backdropOpacity, finishClose, hiddenOffset, isClosing, open, reducedMotion, translateY]);

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.value,
  }));

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  const dragGesture = Gesture.Pan()
    .enabled(Platform.OS !== 'web')
    .onUpdate((event) => {
      if (isClosing.value) return;
      const dragY = Math.max(0, event.translationY);
      translateY.value = dragY;
      backdropOpacity.value = Math.max(0.15, 1 - dragY / hiddenOffset);
    })
    .onEnd((event) => {
      if (isClosing.value) return;
      if (event.translationY > SHEET_DISMISS_DISTANCE || event.velocityY > SHEET_DISMISS_VELOCITY) {
        isClosing.value = true;
        runOnJS(requestDragDismiss)();
      } else {
        backdropOpacity.value = withTiming(1, { duration: 160 });
        translateY.value = withSpring(0, { damping: 24, stiffness: 300, mass: 0.9 });
      }
    })
    .onFinalize((_event, success) => {
      // Snap cleanly back if the OS interrupts a drag (e.g. notification shade or incoming call).
      if (!success && !isClosing.value) {
        backdropOpacity.value = withTiming(1, { duration: 160 });
        translateY.value = withSpring(0, { damping: 24, stiffness: 300, mass: 0.9 });
      }
    });

  const handleHeader = (
    <YStack>
      <YStack items="center" pt="2.5" pb="1">
        <YStack width={38} height={4} rounded={2} bg="surface3" />
      </YStack>
      <XStack px="4" py="2.5" items="center" justify="space-between" gap="3" borderBottomWidth={1} borderBottomColor="surface3">
        <YStack flex={1} gap="0.5" minW={0}>
          <Text
            fontFamily="heading"
            fontSize="5"
            fontWeight="700"
            color="text0"
            numberOfLines={1}
            dynamicTypeRamp="headline"
            maxFontSizeMultiplier={1.5}
          >
            {title}
          </Text>
          {subtitle && (
            <Text fontSize="2" color="text1" numberOfLines={1}>{subtitle}</Text>
          )}
        </YStack>
        <Button
          variant="quiet"
          width={44}
          height={44}
          px={0}
          rounded={22}
          onPress={requestClose}
          aria-label={`Close ${title}`}
          icon={<Ionicons name="close" size={20} color={theme.text1.val} />}
        />
      </XStack>
    </YStack>
  );

  const modalBody = (
    <BottomSheetContext.Provider value={true}>
      <BottomSheetPhotoOverlayContext.Provider value={setPhotoOverlay}>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
          style={[
            { flex: 1, justifyContent: 'flex-end', position: 'relative' },
            // On web, RN Modal portals to document.body outside the root font wrapper.
            Platform.OS === 'web' ? ({ fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, sans-serif' } as object) : null,
          ]}
        >
          <Animated.View
            pointerEvents="none"
            style={[
              { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.45)' },
              backdropStyle,
            ]}
          />
          <Pressable
            style={{ flex: 1 }}
            onPress={requestClose}
            accessibilityRole="button"
            accessibilityLabel={`Dismiss ${title}`}
          />
          <Animated.View style={[{ maxHeight: '85%' }, sheetStyle]}>
            <YStack
              bg="surface1"
              borderTopWidth={1}
              borderTopColor="surface3"
              borderTopLeftRadius={20}
              borderTopRightRadius={20}
              maxH="100%"
              pb={Math.max(insets.bottom, 16)}
            >
              {Platform.OS === 'web' ? handleHeader : <GestureDetector gesture={dragGesture}>{handleHeader}</GestureDetector>}
              <ScrollView
                contentContainerStyle={{ padding: 16, gap: 10 }}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
              >
                {children}
              </ScrollView>
            </YStack>
          </Animated.View>
          {photoOverlay && (
            <YStack position="absolute" t={0} r={0} b={0} l={0} z={100001} pointerEvents="auto">
              <PhotoViewerContent
                visible
                uri={photoOverlay.uri}
                title={photoOverlay.title}
                caption={photoOverlay.caption}
                onClose={photoOverlay.onClose}
              />
            </YStack>
          )}
        </KeyboardAvoidingView>
      </BottomSheetPhotoOverlayContext.Provider>
    </BottomSheetContext.Provider>
  );

  return (
    <Modal visible={mounted} transparent animationType="none" onRequestClose={handleRequestClose}>
      {/* On Android/iOS, React Native Modal mounts a separate native window outside PowerAppsProvider's
          GestureHandlerRootView, so the pan-to-dismiss handle needs its own root inside the Modal. */}
      {Platform.OS === 'web' ? modalBody : <GestureHandlerRootView style={{ flex: 1 }}>{modalBody}</GestureHandlerRootView>}
    </Modal>
  );
}

// ─── SelectSheet ─────────────────────────────────────────────────────────────

export type SelectSheetOption = {
  value: string;
  label: string;
  subtitle?: string;
};

/**
 * Trigger button + searchable picker for lookup, choice, or category fields.
 * Opens a `BottomSheet` on standalone screens, and automatically renders as an inline expandable
 * picker when already inside a `BottomSheet` so iOS never stacks nested React Native `<Modal>`s.
 */
export function SelectSheet({
  label,
  value,
  options,
  placeholder = 'Choose an option',
  searchable = false,
  onChange,
}: {
  label: string;
  value?: string;
  options: SelectSheetOption[];
  placeholder?: string;
  searchable?: boolean;
  onChange: (value: string) => void;
}) {
  const theme = useTheme();
  const insideBottomSheet = useContext(BottomSheetContext);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const current = options.find((opt) => opt.value === value);
  const filtered = searchable && query.trim()
    ? options.filter((opt) => `${opt.label} ${opt.subtitle ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()))
    : options;

  const pickerBody = (
    <YStack gap="2">
      {searchable && (
        <SearchField value={query} onChangeText={setQuery} placeholder={`Search ${label.toLowerCase()}…`} />
      )}
      {filtered.length === 0 ? (
        <Text fontSize="3" color="text1" text="center" py="4">No matching options</Text>
      ) : (
        filtered.map((opt) => (
          <RowPick
            key={opt.value}
            label={opt.label}
            subtitle={opt.subtitle}
            selected={opt.value === value}
            onPress={() => {
              onChange(opt.value);
              setOpen(false);
            }}
          />
        ))
      )}
    </YStack>
  );

  return (
    <YStack gap="2">
      <XStack
        minH={44}
        px="3"
        rounded="3"
        bg="surface1"
        borderWidth={1}
        borderColor={open ? 'accentBase' : 'surface3'}
        items="center"
        justify="space-between"
        gap="2"
        opacity="press:0.8"
        role="button"
        tabIndex={0}
        aria-label={`${label}: ${current?.label ?? placeholder}`}
        onPress={() => {
          triggerHaptic('selection');
          setQuery('');
          setOpen((prev) => (insideBottomSheet ? !prev : true));
        }}
      >
        <Text fontSize="4" color={current ? 'text0' : 'text1'} flex={1} numberOfLines={1}>
          {current?.label ?? placeholder}
        </Text>
        <Ionicons name={insideBottomSheet && open ? 'chevron-up' : 'chevron-down'} size={18} color={theme.text1.val} />
      </XStack>
      {insideBottomSheet ? (
        open ? (
          <YStack p="2.5" rounded="4" bg="surface0" borderWidth={1} borderColor="surface3" maxH={260}>
            <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled">
              {pickerBody}
            </ScrollView>
          </YStack>
        ) : null
      ) : (
        <BottomSheet open={open} onOpenChange={setOpen} title={label}>
          {pickerBody}
        </BottomSheet>
      )}
    </YStack>
  );
}

// ─── SegmentedControl ────────────────────────────────────────────────────────

const SEGMENT_PADDING = 4;
const SEGMENT_GAP = 4;

export function SegmentedControl({
  options,
  selectedKey,
  onChange,
  label = 'View selector',
}: {
  options: Array<{ key: string; label: string; count?: number }>;
  selectedKey: string;
  onChange: (key: string) => void;
  label?: string;
}) {
  const theme = useTheme();
  const reducedMotion = useReducedMotion();
  const [containerWidth, setContainerWidth] = useState(0);
  const selectedIndex = Math.max(0, options.findIndex((opt) => opt.key === selectedKey));
  const segmentWidth = containerWidth > 0 && options.length > 0
    ? (containerWidth - SEGMENT_PADDING * 2 - SEGMENT_GAP * Math.max(0, options.length - 1)) / options.length
    : 0;
  const indicatorX = useSharedValue(0);
  const hasMeasuredRef = useRef(false);

  useEffect(() => {
    if (segmentWidth <= 0) return;
    const target = selectedIndex * (segmentWidth + SEGMENT_GAP);
    if (!hasMeasuredRef.current || reducedMotion) {
      hasMeasuredRef.current = true;
      indicatorX.value = target;
      return;
    }
    indicatorX.value = withSpring(target, { damping: 22, stiffness: 320, mass: 0.8 });
    return () => cancelAnimation(indicatorX);
  }, [indicatorX, reducedMotion, segmentWidth, selectedIndex]);

  const indicatorStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: indicatorX.value }],
  }));

  return (
    <XStack
      position="relative"
      p={SEGMENT_PADDING}
      gap={SEGMENT_GAP}
      rounded="4"
      bg="surface3"
      role="group"
      aria-label={label}
      onLayout={(event) => {
        const nextWidth = event.nativeEvent.layout.width;
        if (nextWidth > 0 && Math.abs(nextWidth - containerWidth) > 0.5) {
          setContainerWidth(nextWidth);
        }
      }}
    >
      {segmentWidth > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[
            {
              position: 'absolute',
              zIndex: 0,
              top: SEGMENT_PADDING,
              bottom: SEGMENT_PADDING,
              left: SEGMENT_PADDING,
              width: segmentWidth,
              borderRadius: 8,
              backgroundColor: theme.surface1.val,
            },
            shadows.sm,
            indicatorStyle,
          ]}
        />
      )}
      {options.map((opt) => {
        const selected = opt.key === selectedKey;
        const text = typeof opt.count === 'number' ? `${opt.label} (${opt.count})` : opt.label;
        return (
          <XStack
            key={opt.key}
            position="relative"
            z={1}
            flex={1}
            minH={44}
            px="2.5"
            py="1.5"
            rounded="3"
            items="center"
            justify="center"
            bg={segmentWidth === 0 && selected ? 'surface1' : 'transparent'}
            {...(segmentWidth === 0 && selected ? shadows.sm : null)}
            opacity="press:0.8"
            role="button"
            tabIndex={0}
            {...selectedState(selected)}
            aria-label={text}
            onPress={() => { triggerHaptic('selection'); onChange(opt.key); }}
          >
            <Text
              fontSize="3"
              fontWeight={selected ? '700' : '500'}
              color={selected ? 'text0' : 'text1'}
              numberOfLines={1}
              dynamicTypeRamp="caption1"
              maxFontSizeMultiplier={1.5}
            >
              {text}
            </Text>
          </XStack>
        );
      })}
    </XStack>
  );
}

// ─── SwitchRow ───────────────────────────────────────────────────────────────

export function SwitchRow({
  label,
  subtitle,
  iconName,
  value,
  onValueChange,
  disabled = false,
}: {
  label: string;
  subtitle?: string;
  iconName?: IoniconName;
  value: boolean;
  onValueChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <XStack
      items="center"
      justify="space-between"
      gap="3"
      px="4"
      py="3"
      minH={52}
      bg="surface1"
      opacity={disabled ? 0.55 : 1}
    >
      {iconName && <Ionicons name={iconName} size={20} color={theme.text1.val} />}
      <YStack flex={1} gap="0.5" minW={0}>
        <Text fontSize="4" fontWeight="500" color="text0">{label}</Text>
        {subtitle && <Text fontSize="2" color="text1">{subtitle}</Text>}
      </YStack>
      <Switch
        value={value}
        onValueChange={(next) => { triggerHaptic('selection'); onValueChange(next); }}
        disabled={disabled}
        accessibilityLabel={label}
        trackColor={{ false: theme.surface3.val, true: theme.accentBase.val }}
        // On Android Material 3 dark mode, `surface1` blends into the track; use high-contrast thumb colors.
        thumbColor={Platform.OS === 'android' ? (value ? theme.accentOnAccent.val : theme.text1.val) : undefined}
      />
    </XStack>
  );
}

// ─── ToastBanner ─────────────────────────────────────────────────────────────

const TOAST_TONES = {
  success: { bg: 'statusCompleteBg', fg: 'statusComplete', icon: 'checkmark-circle' as IoniconName },
  info:    { bg: 'statusInProgressBg', fg: 'statusInProgress', icon: 'information-circle' as IoniconName },
  warning: { bg: 'statusPendingBg', fg: 'statusPending', icon: 'warning' as IoniconName },
  danger:  { bg: 'statusOverdueBg', fg: 'statusOverdue', icon: 'alert-circle' as IoniconName },
} as const;

export function ToastBanner({
  visible,
  message,
  tone = 'success',
  action,
  durationMs = 3500,
  floating = true,
  bottomOffset = 72,
  onDismiss,
}: {
  visible: boolean;
  message: string;
  tone?: keyof typeof TOAST_TONES;
  action?: { label: string; onPress: () => void };
  durationMs?: number;
  /** When true (default), renders inside a floating Tamagui Portal above bottom chrome with zero layout shift. */
  floating?: boolean;
  /** Clearance above the bottom edge (defaults to 72pt + safe-area bottom to clear bottom tab bars). */
  bottomOffset?: number;
  onDismiss?: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const [rendered, setRendered] = useState(visible);
  const renderedRef = useRef(visible);
  renderedRef.current = rendered;
  const enterY = useSharedValue(reducedMotion ? 0 : 18);
  const enterOpacity = useSharedValue(reducedMotion ? 1 : 0);

  useEffect(() => {
    if (visible) {
      setRendered(true);
      if (tone === 'success') triggerHaptic('success');
      if (reducedMotion) {
        enterY.value = 0;
        enterOpacity.value = 1;
        return;
      }
      enterY.value = 18;
      enterOpacity.value = 0;
      enterOpacity.value = withTiming(1, { duration: 180 });
      enterY.value = withSpring(0, { damping: 20, stiffness: 300, mass: 0.8 });
    } else if (renderedRef.current) {
      // Check live `renderedRef` so an interrupted exit (e.g. message/tone changing while
      // `visible` is already false) still finishes unmounting the toast.
      if (Platform.OS === 'web' || reducedMotion) {
        setRendered(false);
        return;
      }
      enterOpacity.value = withTiming(0, { duration: 150 });
      enterY.value = withTiming(14, { duration: 150 }, (finished) => {
        if (finished) runOnJS(setRendered)(false);
      });
    }
    return () => {
      cancelAnimation(enterY);
      cancelAnimation(enterOpacity);
    };
  }, [enterOpacity, enterY, message, reducedMotion, tone, visible]);

  useEffect(() => {
    if (!visible || !onDismiss || durationMs <= 0) return undefined;
    const timer = setTimeout(onDismiss, durationMs);
    return () => clearTimeout(timer);
  }, [visible, message, tone, onDismiss, durationMs]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: enterOpacity.value,
    transform: [{ translateY: enterY.value }],
  }));

  if (!rendered) return null;
  const style = TOAST_TONES[tone];

  const banner = (
    <Animated.View pointerEvents="auto" style={animatedStyle}>
      <XStack
        px="3.5"
        py="3"
        rounded="4"
        bg={style.bg}
        borderWidth={1}
        borderColor={style.fg}
        items="center"
        gap="2.5"
        role="status"
        aria-live="polite"
        {...shadows.md}
      >
        <Ionicons name={style.icon} size={18} color={theme[style.fg].val} />
        <Text fontSize="3" fontWeight="600" color={style.fg} flex={1}>{message}</Text>
        {action && (
          <Button variant="quiet" minH={44} px="2" onPress={action.onPress}>
            <Button.Text fontWeight="700" color={style.fg}>{action.label}</Button.Text>
          </Button>
        )}
      </XStack>
    </Animated.View>
  );

  if (!floating) return banner;

  return (
    <Portal zIndex={100000}>
      <YStack
        position="absolute"
        l={16}
        r={16}
        b={Math.max(insets.bottom, 12) + bottomOffset}
        pointerEvents="box-none"
      >
        {banner}
      </YStack>
    </Portal>
  );
}

// ─── KeyboardDoneBar ─────────────────────────────────────────────────────────

/**
 * Native iOS keyboard accessory bar with a Done button for numeric/decimal pads (which have no
 * Return key on iOS). Attach by passing the same `inputAccessoryViewID={nativeID}` to `<Input>`.
 * Renders `null` on Android and web.
 */
export function KeyboardDoneBar({
  nativeID,
  label = 'Done',
}: {
  nativeID: string;
  label?: string;
}) {
  if (Platform.OS !== 'ios') return null;
  return (
    <InputAccessoryView nativeID={nativeID}>
      <XStack
        bg="surface1"
        borderTopWidth={1}
        borderTopColor="surface3"
        px="4"
        py="1.5"
        justify="flex-end"
      >
        <Button variant="quiet" minH={44} px="3" onPress={() => Keyboard.dismiss()}>
          <Button.Text fontWeight="600" color="accentDeep">{label}</Button.Text>
        </Button>
      </XStack>
    </InputAccessoryView>
  );
}

// ─── Stepper ─────────────────────────────────────────────────────────────────

function decimalPlaces(num: number): number {
  const text = String(num).toLowerCase();
  if (text.includes('e-')) {
    const [mantissa, exp] = text.split('e-');
    return (mantissa.split('.')[1]?.length ?? 0) + Number(exp);
  }
  return text.split('.')[1]?.length ?? 0;
}

/**
 * Normalizes floating-point arithmetic (e.g. `0.2 + 0.1 === 0.30000000000000004`) to the higher
 * decimal precision of `origin` and `step` so fractional offsets (`value={0.5}, step={1}`) and
 * fractional steps (`value={0.05}, step={0.1}`) both stay exact.
 */
export function normalizeStepValue(candidate: number, step: number, origin = 0): number {
  const decimals = Math.max(decimalPlaces(origin), decimalPlaces(step));
  const normalized = Number(candidate.toFixed(Math.min(decimals, 12)));
  return Object.is(normalized, -0) ? 0 : normalized;
}

export function Stepper({
  label,
  value,
  min = 0,
  max = 999,
  step = 1,
  onChange,
}: {
  label?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (next: number) => void;
}) {
  const theme = useTheme();
  const nextDec = normalizeStepValue(value - step, step, value);
  const nextInc = normalizeStepValue(value + step, step, value);
  const canDec = nextDec >= min;
  const canInc = nextInc <= max;

  return (
    <XStack items="center" justify="space-between" gap="3">
      {label && <Text fontSize="4" fontWeight="500" color="text0" flex={1}>{label}</Text>}
      <XStack items="center" gap="2">
        <Button
          width={44}
          height={44}
          px={0}
          rounded={22}
          bg="surface1"
          borderWidth={1}
          borderColor="surface3"
          disabled={!canDec}
          opacity={canDec ? 1 : 0.4}
          transition="quicker"
          scale="press:0.95"
          aria-label={`Decrease ${label ?? 'value'}`}
          onPress={() => { triggerHaptic('selection'); onChange(Math.max(min, nextDec)); }}
          icon={<Ionicons name="remove" size={18} color={theme.text0.val} />}
        />
        <Text
          fontSize="5"
          fontWeight="700"
          color="text0"
          minW={36}
          text="center"
          style={{ fontVariant: ['tabular-nums'] }}
        >
          {String(value)}
        </Text>
        <Button
          width={44}
          height={44}
          px={0}
          rounded={22}
          bg="accentBase"
          disabled={!canInc}
          opacity={canInc ? 1 : 0.4}
          transition="quicker"
          scale="press:0.95"
          aria-label={`Increase ${label ?? 'value'}`}
          onPress={() => { triggerHaptic('selection'); onChange(Math.min(max, nextInc)); }}
          icon={<Ionicons name="add" size={18} color={theme.accentOnAccent.val} />}
        />
      </XStack>
    </XStack>
  );
}

// ─── OfflineBanner ───────────────────────────────────────────────────────────

/** Communicates offline state and queued local mutations without blocking screen interaction. */
export function OfflineBanner({
  offline = false,
  pendingCount = 0,
  onRetry,
}: {
  offline?: boolean;
  pendingCount?: number;
  onRetry?: () => void;
}) {
  const theme = useTheme();
  if (!offline && pendingCount <= 0) return null;

  const tone = offline ? TOAST_TONES.warning : TOAST_TONES.info;
  const text = offline
    ? pendingCount > 0
      ? `Offline — ${pendingCount} change${pendingCount === 1 ? '' : 's'} queued to sync`
      : 'Offline — showing cached data'
    : `Syncing ${pendingCount} pending change${pendingCount === 1 ? '' : 's'}…`;

  return (
    <XStack
      px="4"
      py="2.5"
      bg={tone.bg}
      borderBottomWidth={1}
      borderBottomColor="surface3"
      items="center"
      justify="space-between"
      gap="2"
      role="status"
      aria-live="polite"
    >
      <XStack items="center" gap="2" flex={1}>
        <Ionicons name={offline ? 'cloud-offline-outline' : 'sync-outline'} size={17} color={theme[tone.fg].val} />
        <Text fontSize="2" fontWeight="600" color={tone.fg} flex={1}>{text}</Text>
      </XStack>
      {onRetry && !offline && (
        <Button variant="quiet" minH={44} px="2" onPress={onRetry}>
          <Button.Text fontSize="2" fontWeight="700" color={tone.fg}>Sync now</Button.Text>
        </Button>
      )}
    </XStack>
  );
}

// ─── TimelineItem ────────────────────────────────────────────────────────────

export function TimelineItem({
  title,
  subtitle,
  timestamp,
  status = 'in-progress',
  isLast = false,
}: {
  title: string;
  subtitle?: string;
  timestamp?: string;
  status?: StatusVariant;
  isLast?: boolean;
}) {
  const dotColor = STATUS_STYLES[status].text;
  return (
    <XStack gap="3">
      <YStack items="center" width={16} pt="1.5">
        <YStack width={10} height={10} rounded={5} bg={dotColor} />
        {!isLast && <YStack width={2} flex={1} minH={28} bg="surface3" my="1" />}
      </YStack>
      <YStack flex={1} pb={isLast ? '1' : '4'} gap="0.5" minW={0}>
        <XStack items="center" justify="space-between" gap="2">
          <Text fontSize="4" fontWeight="600" color="text0" text="left" flex={1} numberOfLines={2}>{title}</Text>
          {timestamp && (
            <Text fontSize="1" color="text1" style={{ fontVariant: ['tabular-nums'] }}>{timestamp}</Text>
          )}
        </XStack>
        {subtitle && <Text fontSize="2" color="text1" text="left">{subtitle}</Text>}
      </YStack>
    </XStack>
  );
}

// ─── ListFooter ──────────────────────────────────────────────────────────────

/**
 * Standard pagination footer for `FlatList` / `SectionList` backed by `useCursorListData`:
 * renders an inline loading spinner while fetching the next page, an inline retry row if
 * a subsequent page fails, or a subtle end-of-list cap once all pages are loaded.
 */
export function ListFooter({
  loading = false,
  hasMore = false,
  error,
  itemCount = 0,
  onRetry,
  endLabel = 'All caught up',
}: {
  loading?: boolean;
  hasMore?: boolean;
  error?: string | null;
  itemCount?: number;
  onRetry?: () => void;
  endLabel?: string;
}) {
  const theme = useTheme();
  if (loading) {
    return (
      <XStack py="4" px="4" items="center" justify="center" gap="2" role="status" aria-live="polite">
        <Spinner size="small" color={theme.accentDeep.val} />
        <Text fontSize="2" color="text1">Loading more…</Text>
      </XStack>
    );
  }
  if (error) {
    return (
      <XStack py="3" px="4" items="center" justify="center" gap="2" role="alert">
        <Ionicons name="alert-circle-outline" size={18} color={theme.statusOverdue.val} />
        <Text fontSize="2" color="text1" flex={1} numberOfLines={2}>{error}</Text>
        {onRetry && (
          <Button variant="quiet" minH={44} px="3" onPress={onRetry}>
            <Button.Text fontWeight="600" color="accentDeep">Retry</Button.Text>
          </Button>
        )}
      </XStack>
    );
  }
  if (!hasMore && itemCount > 0) {
    return (
      <YStack py="4" px="4" items="center">
        <Text fontSize="2" color="text1" text="center">{endLabel}</Text>
      </YStack>
    );
  }
  return null;
}

// ─── StickySectionHeader ─────────────────────────────────────────────────────

/** Opaque sticky group header for `SectionList` (date buckets, status queues, shift groups). */
export function StickySectionHeader({
  title,
  count,
  trailing,
}: {
  title: string;
  count?: number;
  trailing?: React.ReactNode;
}) {
  return (
    <XStack
      px="4"
      py="2"
      bg="surface0"
      borderBottomWidth={1}
      borderBottomColor="surface3"
      items="center"
      justify="space-between"
      gap="2"
      role="heading"
    >
      <XStack items="center" gap="2" flex={1} minW={0}>
        <Text fontSize="2" fontWeight="700" color="text1" letterSpacing={0.4} numberOfLines={1}>
          {title}
        </Text>
        {typeof count === 'number' && (
          <YStack px="2" py="0.5" rounded="10" bg="accentSoft">
            <Text fontSize="1" fontWeight="600" color="text0" style={{ fontVariant: ['tabular-nums'] }}>
              {String(count)}
            </Text>
          </YStack>
        )}
      </XStack>
      {trailing}
    </XStack>
  );
}

// ─── PhotoViewer ─────────────────────────────────────────────────────────────

const PHOTO_DISMISS_DISTANCE = 110;
const PHOTO_DISMISS_VELOCITY = 700;

function PhotoViewerContent({
  visible,
  uri,
  title,
  caption,
  onClose,
}: {
  visible: boolean;
  uri: string;
  title?: string;
  caption?: string;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const defaultStageH = Math.max(240, windowHeight * 0.72);
  const stageWidth = useSharedValue(windowWidth);
  const stageHeight = useSharedValue(defaultStageH);
  const containedWidth = useSharedValue(windowWidth);
  const containedHeight = useSharedValue(defaultStageH);
  const naturalSizeRef = useRef<{ width: number; height: number } | null>(null);
  const loadedUriRef = useRef<string | null>(null);

  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const panX = useSharedValue(0);
  const savedPanX = useSharedValue(0);
  const panY = useSharedValue(0);
  const savedPanY = useSharedValue(0);
  const dismissY = useSharedValue(0);
  const backdropOpacity = useSharedValue(1);
  const isClosing = useSharedValue(false);
  const isPinching = useSharedValue(false);

  const updateContainedBounds = useCallback(
    (sW: number, sH: number, nat: { width: number; height: number } | null) => {
      stageWidth.value = sW;
      stageHeight.value = sH;
      let cW = sW;
      let cH = sH;
      if (nat && nat.width > 0 && nat.height > 0) {
        const stageAspect = sW / Math.max(1, sH);
        const imageAspect = nat.width / nat.height;
        if (imageAspect > stageAspect) {
          cW = sW;
          cH = sW / imageAspect;
        } else {
          cH = sH;
          cW = sH * imageAspect;
        }
      }
      containedWidth.value = cW;
      containedHeight.value = cH;
      // Re-clamp active pan offsets when the stage resizes (e.g. device rotation while zoomed).
      // Adjust `savedPanX/Y` only by the clamp delta so an active pan gesture's start baseline is
      // never overwritten (preventing double-counted translation if onLayout/onLoad fires mid-pan).
      if (savedScale.value > 1.05) {
        const maxX = Math.max(0, (savedScale.value * cW - sW) / 2);
        const maxY = Math.max(0, (savedScale.value * cH - sH) / 2);
        const clampedX = Math.max(-maxX, Math.min(maxX, panX.value));
        const clampedY = Math.max(-maxY, Math.min(maxY, panY.value));
        const deltaX = clampedX - panX.value;
        const deltaY = clampedY - panY.value;
        if (deltaX !== 0) {
          panX.value = clampedX;
          savedPanX.value += deltaX;
        }
        if (deltaY !== 0) {
          panY.value = clampedY;
          savedPanY.value += deltaY;
        }
      }
    },
    [containedHeight, containedWidth, panX, panY, savedPanX, savedPanY, savedScale, stageHeight, stageWidth],
  );

  const finishClose = useCallback(() => {
    onCloseRef.current();
  }, []);

  // Clear natural image dimensions ONLY when `uri` actually changes — never on rotation
  // (`onLayout` recomputes contained bounds from the preserved `naturalSizeRef.current`),
  // and never after `onLoad` already recorded dimensions for the current `uri`.
  useEffect(() => {
    if (loadedUriRef.current === uri) return;
    naturalSizeRef.current = null;
    loadedUriRef.current = null;
    updateContainedBounds(stageWidth.value, stageHeight.value, null);
  }, [stageHeight, stageWidth, updateContainedBounds, uri]);

  // Reset interaction state only when `visible` or `uri` changes — never on device rotation or
  // when the parent passes a fresh inline `onClose` callback on unrelated re-renders.
  useEffect(() => {
    if (!visible) return undefined;
    isClosing.value = false;
    isPinching.value = false;
    scale.value = 1;
    savedScale.value = 1;
    panX.value = 0;
    savedPanX.value = 0;
    panY.value = 0;
    savedPanY.value = 0;
    dismissY.value = 0;
    backdropOpacity.value = 1;
    return () => {
      cancelAnimation(scale);
      cancelAnimation(panX);
      cancelAnimation(panY);
      cancelAnimation(dismissY);
      cancelAnimation(backdropOpacity);
    };
  }, [backdropOpacity, dismissY, isClosing, isPinching, panX, panY, savedPanX, savedPanY, savedScale, scale, uri, visible]);

  // Keep Android hardware back handling in its own effect using `onCloseRef` so parent re-renders
  // never tear down or reset active pinch/pan gestures.
  useEffect(() => {
    if (!visible || Platform.OS !== 'android') return undefined;
    const backSub = BackHandler.addEventListener('hardwareBackPress', () => {
      onCloseRef.current();
      return true;
    });
    return () => backSub.remove();
  }, [visible]);

  const pinchGesture = Gesture.Pinch()
    .enabled(Platform.OS !== 'web')
    .onBegin(() => {
      isPinching.value = true;
      dismissY.value = 0;
      backdropOpacity.value = 1;
    })
    .onUpdate((event) => {
      const next = Math.min(4, Math.max(0.85, savedScale.value * event.scale));
      scale.value = next;
    })
    .onEnd(() => {
      if (scale.value <= 1.02) {
        savedScale.value = 1;
        savedPanX.value = 0;
        savedPanY.value = 0;
        scale.value = reducedMotion ? 1 : withSpring(1, { damping: 22, stiffness: 280 });
        panX.value = reducedMotion ? 0 : withSpring(0, { damping: 22, stiffness: 280 });
        panY.value = reducedMotion ? 0 : withSpring(0, { damping: 22, stiffness: 280 });
      } else {
        const clamped = Math.min(4, scale.value);
        savedScale.value = clamped;
        scale.value = clamped;
        // Clamp pan offsets against the measured stage & contained image dimensions so zoomed
        // landscape/portrait photos can never pan off-screen.
        const maxX = Math.max(0, (clamped * containedWidth.value - stageWidth.value) / 2);
        const maxY = Math.max(0, (clamped * containedHeight.value - stageHeight.value) / 2);
        const clampedX = Math.max(-maxX, Math.min(maxX, panX.value));
        const clampedY = Math.max(-maxY, Math.min(maxY, panY.value));
        savedPanX.value = clampedX;
        savedPanY.value = clampedY;
        panX.value = reducedMotion ? clampedX : withSpring(clampedX, { damping: 22, stiffness: 280 });
        panY.value = reducedMotion ? clampedY : withSpring(clampedY, { damping: 22, stiffness: 280 });
      }
    })
    .onFinalize(() => {
      isPinching.value = false;
    });

  const doubleTapGesture = Gesture.Tap()
    .enabled(Platform.OS !== 'web')
    .numberOfTaps(2)
    .onEnd(() => {
      const nextScale = savedScale.value > 1.2 ? 1 : 2.5;
      savedScale.value = nextScale;
      if (nextScale === 1) {
        savedPanX.value = 0;
        savedPanY.value = 0;
        panX.value = reducedMotion ? 0 : withSpring(0, { damping: 22, stiffness: 280 });
        panY.value = reducedMotion ? 0 : withSpring(0, { damping: 22, stiffness: 280 });
      }
      scale.value = reducedMotion ? nextScale : withSpring(nextScale, { damping: 22, stiffness: 280 });
    });

  // Restrict pan/dismiss to a single pointer and suppress while pinching so two-finger zoom
  // never triggers vertical swipe-dismiss or dims the backdrop.
  const panGesture = Gesture.Pan()
    .enabled(Platform.OS !== 'web')
    .maxPointers(1)
    .onUpdate((event) => {
      if (isClosing.value || isPinching.value) return;
      if (savedScale.value > 1.05) {
        const maxX = Math.max(0, (savedScale.value * containedWidth.value - stageWidth.value) / 2);
        const maxY = Math.max(0, (savedScale.value * containedHeight.value - stageHeight.value) / 2);
        panX.value = Math.max(-maxX, Math.min(maxX, savedPanX.value + event.translationX));
        panY.value = Math.max(-maxY, Math.min(maxY, savedPanY.value + event.translationY));
      } else {
        dismissY.value = event.translationY;
        backdropOpacity.value = Math.max(0.2, 1 - Math.abs(event.translationY) / Math.max(300, windowHeight * 0.5));
      }
    })
    .onEnd((event) => {
      if (isClosing.value || isPinching.value) return;
      if (savedScale.value > 1.05) {
        savedPanX.value = panX.value;
        savedPanY.value = panY.value;
        return;
      }
      if (Math.abs(event.translationY) > PHOTO_DISMISS_DISTANCE || Math.abs(event.velocityY) > PHOTO_DISMISS_VELOCITY) {
        isClosing.value = true;
        const targetY = event.translationY >= 0 ? windowHeight : -windowHeight;
        backdropOpacity.value = withTiming(0, { duration: 160 });
        dismissY.value = withTiming(targetY, { duration: 180, easing: Easing.in(Easing.cubic) }, (finished) => {
          if (finished) runOnJS(finishClose)();
          else isClosing.value = false;
        });
      } else {
        backdropOpacity.value = withTiming(1, { duration: 160 });
        dismissY.value = withSpring(0, { damping: 24, stiffness: 300 });
      }
    })
    .onFinalize((_event, success) => {
      if (!success && !isClosing.value && savedScale.value <= 1.05) {
        backdropOpacity.value = withTiming(1, { duration: 160 });
        dismissY.value = withSpring(0, { damping: 24, stiffness: 300 });
      }
    });

  const combinedGesture = Gesture.Simultaneous(pinchGesture, Gesture.Race(doubleTapGesture, panGesture));

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: backdropOpacity.value,
  }));

  const imageStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: panX.value },
      { translateY: panY.value + dismissY.value },
      { scale: scale.value },
    ],
  }));

  const photoStage = (
    <Animated.View
      style={[{ flex: 1, alignItems: 'center', justifyContent: 'center' }, imageStyle]}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        if (width > 0 && height > 0) {
          updateContainedBounds(width, height, naturalSizeRef.current);
        }
      }}
    >
      <Image
        source={{ uri }}
        contentFit="contain"
        accessibilityLabel={title ?? caption ?? 'Photo preview'}
        style={{ width: '100%', height: '100%' }}
        onLoad={(event) => {
          const src = event.source;
          if (src && src.width > 0 && src.height > 0) {
            loadedUriRef.current = uri;
            naturalSizeRef.current = { width: src.width, height: src.height };
            updateContainedBounds(stageWidth.value, stageHeight.value, naturalSizeRef.current);
          }
        }}
      />
    </Animated.View>
  );

  return (
    <YStack flex={1} position="relative">
      <Animated.View
        pointerEvents="none"
        style={[
          { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.92)' },
          backdropStyle,
        ]}
      />
      <XStack
        px="4"
        pt={Math.max(insets.top, 12)}
        pb="2"
        items="center"
        justify="space-between"
        gap="3"
        z={2}
      >
        <Text fontSize="4" fontWeight="600" color="white" flex={1} numberOfLines={1}>
          {title ?? ''}
        </Text>
        <Button
          variant="quiet"
          width={44}
          height={44}
          px={0}
          rounded={22}
          bg="rgba(255,255,255,0.16)"
          onPress={() => onCloseRef.current()}
          aria-label="Close photo"
          icon={<Ionicons name="close" size={22} color="white" />}
        />
      </XStack>
      {Platform.OS === 'web' ? photoStage : <GestureDetector gesture={combinedGesture}>{photoStage}</GestureDetector>}
      {caption ? (
        <YStack px="4" pt="2" pb={Math.max(insets.bottom, 16)} z={2}>
          <Text fontSize="3" color="white" text="center">{caption}</Text>
        </YStack>
      ) : (
        <YStack height={Math.max(insets.bottom, 16)} />
      )}
    </YStack>
  );
}

/**
 * Full-screen photo lightbox for inspection photos, receipts, proof-of-delivery, and product imagery.
 * On iOS/Android supports UI-thread pinch-to-zoom (1x–4x), double-tap zoom (1x ↔ 2.5x), pan while
 * zoomed, and vertical swipe-down to dismiss; on web renders a clean modal lightbox without pan conflicts.
 * Automatically mounts inside a parent `BottomSheet`'s own native `<Modal>` window when nested there
 * (so it renders above the sheet instead of behind it) and inside Tamagui `<Portal>` on standalone screens.
 */
export function PhotoViewer({
  visible,
  uri,
  title,
  caption,
  onClose,
}: {
  visible: boolean;
  uri: string | null | undefined;
  title?: string;
  caption?: string;
  onClose: () => void;
}) {
  const setSheetPhotoOverlay = useContext(BottomSheetPhotoOverlayContext);
  const ownerToken = useRef(Symbol('PhotoViewer')).current;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const stableOnClose = useCallback(() => {
    onCloseRef.current();
  }, []);

  useEffect(() => {
    if (!setSheetPhotoOverlay || !visible || !uri) return undefined;
    setSheetPhotoOverlay({ owner: ownerToken, uri, title, caption, onClose: stableOnClose });
    // Clear ONLY if this instance still owns the sheet's overlay slot so a hidden sibling
    // PhotoViewer never erases another visible viewer.
    return () => {
      setSheetPhotoOverlay((prev) => (prev?.owner === ownerToken ? null : prev));
    };
  }, [caption, ownerToken, setSheetPhotoOverlay, stableOnClose, title, uri, visible]);

  if (setSheetPhotoOverlay) return null;
  if (!visible || !uri) return null;

  // On standalone screens, render inside Tamagui Portal (pass `open` so @tamagui/portal enables
  // pointer events on its fixed web overlay shell and inherits the root font family on web).
  return (
    <Portal open zIndex={100001}>
      <YStack position="absolute" t={0} r={0} b={0} l={0} pointerEvents="auto">
        <PhotoViewerContent
          visible={visible}
          uri={uri}
          title={title}
          caption={caption}
          onClose={stableOnClose}
        />
      </YStack>
    </Portal>
  );
}

// ─── StepIndicator ───────────────────────────────────────────────────────────

/**
 * Compact multi-step progress header for wizard forms (inspections, intake, claims, onboarding).
 * Displays `Step X of N · <Label>`, a segmented accent progress track, and optional tappable
 * 44pt pills to jump back to already-completed steps.
 */
export function StepIndicator({
  steps,
  currentStep,
  onStepPress,
}: {
  steps: string[];
  /** 0-based active step index. */
  currentStep: number;
  /** Optional handler allowing users to revisit already-completed steps. */
  onStepPress?: (index: number) => void;
}) {
  const theme = useTheme();
  if (steps.length === 0) return null;
  const activeIndex = Math.min(Math.max(0, currentStep), steps.length - 1);
  const activeTitle = steps[activeIndex] ?? '';
  const percent = Math.round(((activeIndex + 1) / steps.length) * 100);

  return (
    <YStack
      gap="2"
      role="progressbar"
      aria-label={`Step ${activeIndex + 1} of ${steps.length}: ${activeTitle}`}
      aria-valuemin={1}
      aria-valuemax={steps.length}
      aria-valuenow={activeIndex + 1}
    >
      <XStack items="center" justify="space-between" gap="2">
        <Text fontSize="2" fontWeight="600" color="text1" style={{ fontVariant: ['tabular-nums'] }}>
          {`Step ${activeIndex + 1} of ${steps.length}`}
        </Text>
        <Text fontSize="3" fontWeight="700" color="text0" flex={1} text="right" numberOfLines={1}>
          {activeTitle}
        </Text>
      </XStack>
      <XStack gap="1.5" width="100%" aria-label={`${percent}% complete`}>
        {steps.map((step, idx) => (
          <YStack
            key={`${step}-${idx}`}
            flex={1}
            height={4}
            rounded={2}
            bg={idx <= activeIndex ? 'accentBase' : 'surface3'}
          />
        ))}
      </XStack>
      {onStepPress && steps.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {steps.map((step, idx) => {
            const completed = idx < activeIndex;
            const current = idx === activeIndex;
            const canJump = completed;
            return (
              <Button
                key={`${step}-${idx}`}
                variant="quiet"
                minH={44}
                px="3"
                rounded="10"
                bg={current ? 'accentSoft' : 'surface1'}
                borderWidth={1}
                borderColor={current ? 'accentBase' : 'surface3'}
                disabled={!canJump}
                opacity={idx > activeIndex ? 0.5 : 1}
                onPress={() => {
                  if (!canJump) return;
                  triggerHaptic('selection');
                  onStepPress(idx);
                }}
              >
                <XStack items="center" gap="1.5">
                  {completed && <Ionicons name="checkmark-circle" size={15} color={theme.accentDeep.val} />}
                  <Button.Text fontSize="2" fontWeight={current ? '700' : '500'} color={current ? 'accentDeep' : 'text1'}>
                    {`${idx + 1}. ${step}`}
                  </Button.Text>
                </XStack>
              </Button>
            );
          })}
        </ScrollView>
      )}
    </YStack>
  );
}

// ─── SelectionBar ────────────────────────────────────────────────────────────

export type SelectionBarAction = {
  label: string;
  iconName?: IoniconName;
  destructive?: boolean;
  disabled?: boolean;
  onPress: () => void;
};

/**
 * Floating contextual batch-action toolbar for multi-select lists (pair with `useSelection()`).
 * Renders inside a Tamagui Portal just below `ToastBanner` so Undo / confirmation toasts layer on top.
 */
export function SelectionBar({
  count,
  actions,
  onClear,
  floating = true,
  bottomOffset = 72,
}: {
  count: number;
  actions: SelectionBarAction[];
  onClear: () => void;
  floating?: boolean;
  bottomOffset?: number;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const visible = count > 0;
  const [rendered, setRendered] = useState(visible);
  const renderedRef = useRef(visible);
  renderedRef.current = rendered;
  const displayCountRef = useRef(count);
  if (count > 0) displayCountRef.current = count;
  const displayCount = count > 0 ? count : displayCountRef.current;
  const visibleActions = actions.slice(0, 2);
  const enterY = useSharedValue(reducedMotion ? 0 : 24);
  const enterOpacity = useSharedValue(reducedMotion ? 1 : 0);

  useEffect(() => {
    if (visible) {
      setRendered(true);
      if (reducedMotion) {
        enterY.value = 0;
        enterOpacity.value = 1;
        return;
      }
      enterY.value = 24;
      enterOpacity.value = 0;
      enterOpacity.value = withTiming(1, { duration: 180 });
      enterY.value = withSpring(0, { damping: 22, stiffness: 300, mass: 0.85 });
    } else if (renderedRef.current) {
      if (Platform.OS === 'web' || reducedMotion) {
        setRendered(false);
        return;
      }
      enterOpacity.value = withTiming(0, { duration: 140 });
      enterY.value = withTiming(20, { duration: 140 }, (finished) => {
        if (finished) runOnJS(setRendered)(false);
      });
    }
    return () => {
      cancelAnimation(enterY);
      cancelAnimation(enterOpacity);
    };
  }, [enterOpacity, enterY, reducedMotion, visible]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: enterOpacity.value,
    transform: [{ translateY: enterY.value }],
  }));

  if (!rendered) return null;

  const bar = (
    <Animated.View pointerEvents="auto" style={animatedStyle}>
      <XStack
        px="2.5"
        py="2"
        rounded="5"
        bg="surface1"
        borderWidth={1}
        borderColor="surface3"
        items="center"
        gap="2"
        role="toolbar"
        aria-label={`${displayCount} selected`}
        {...shadows.lg}
      >
        <Button
          variant="quiet"
          width={44}
          height={44}
          px={0}
          rounded={22}
          onPress={() => { triggerHaptic('selection'); onClear(); }}
          aria-label="Clear selection"
          icon={<Ionicons name="close" size={20} color={theme.text1.val} />}
        />
        <Text
          fontSize="3"
          fontWeight="700"
          color="text0"
          flex={1}
          numberOfLines={1}
          style={{ fontVariant: ['tabular-nums'] }}
        >
          {`${displayCount} selected`}
        </Text>
        {visibleActions.map((act, idx) => {
          const isPrimary = !act.destructive && idx === visibleActions.length - 1;
          const bg = act.disabled
            ? 'surface2'
            : act.destructive
              ? 'statusOverdueBg'
              : isPrimary
                ? 'accentBase'
                : 'accentSoft';
          const fg = act.disabled
            ? 'text2'
            : act.destructive
              ? 'statusOverdue'
              : isPrimary
                ? 'accentOnAccent'
                : 'text0';
          return (
            <Button
              key={act.label}
              minH={44}
              px="3"
              rounded="full"
              bg={bg}
              disabled={act.disabled}
              transition="quicker"
              scale="press:0.97"
              onPress={() => { triggerHaptic('light'); act.onPress(); }}
            >
              <XStack items="center" gap="1.5">
                {act.iconName && <Ionicons name={act.iconName} size={16} color={theme[fg].val} />}
                <Button.Text fontSize="3" fontWeight="600" color={fg}>{act.label}</Button.Text>
              </XStack>
            </Button>
          );
        })}
      </XStack>
    </Animated.View>
  );

  if (!floating) return bar;

  return (
    <Portal zIndex={99000}>
      <YStack
        position="absolute"
        l={16}
        r={16}
        b={Math.max(insets.bottom, 12) + bottomOffset}
        pointerEvents="box-none"
      >
        {bar}
      </YStack>
    </Portal>
  );
}

// ─── Data Visualization Primitives (Pure RN — Zero Chart Library Needed) ─────

/** Compact column sparkline for dashboards and KPI drill-downs. */
export function Sparkline({
  values,
  label,
  height = 40,
  tone = 'neutral',
}: {
  values: number[];
  label: string;
  height?: number;
  tone?: MetricPillTone;
}) {
  if (values.length === 0) return null;
  const max = Math.max(...values, 1);
  const barColor = METRIC_DOT_COLORS[tone];

  return (
    <XStack
      height={height}
      items="flex-end"
      gap="1"
      width="100%"
      role="img"
      aria-label={label}
    >
      {values.map((val, idx) => {
        const barHeight = Math.max(4, Math.round((Math.max(0, val) / max) * height));
        const isLatest = idx === values.length - 1;
        return (
          <YStack
            key={idx}
            flex={1}
            height={barHeight}
            rounded="1"
            bg={barColor}
            opacity={isLatest ? 1 : 0.45}
          />
        );
      })}
    </XStack>
  );
}

/** Segmented horizontal breakdown bar with compact legend for status/budget distributions. */
export function BarStrip({
  segments,
  label,
  height = 10,
}: {
  segments: Array<{ label: string; value: number; tone: MetricPillTone }>;
  label: string;
  height?: number;
}) {
  const total = segments.reduce((sum, seg) => sum + Math.max(0, seg.value), 0);
  if (total <= 0) return null;

  return (
    <YStack gap="2" aria-label={label}>
      <XStack height={height} width="100%" rounded={height / 2} overflow="hidden" bg="surface3" gap={2}>
        {segments
          .filter((seg) => seg.value > 0)
          .map((seg) => (
            <YStack
              key={seg.label}
              flex={seg.value}
              height={height}
              bg={METRIC_DOT_COLORS[seg.tone]}
            />
          ))}
      </XStack>
      <XStack flexWrap="wrap" gap="3">
        {segments.map((seg) => (
          <XStack key={seg.label} items="center" gap="1.5">
            <YStack width={8} height={8} rounded={4} bg={METRIC_DOT_COLORS[seg.tone]} />
            <Text fontSize="2" color="text1">{seg.label}</Text>
            <Text fontSize="2" fontWeight="700" color="text0" style={{ fontVariant: ['tabular-nums'] }}>
              {String(seg.value)}
            </Text>
          </XStack>
        ))}
      </XStack>
    </YStack>
  );
}

/** Circular completion ring built with clipped RN arcs and Reanimated UI-thread sweep on native (no SVG dependency; works on iOS, Android, and web). */
export function ProgressRing({
  value,
  label,
  centerValue,
  size = 76,
  strokeWidth = 8,
  tone = 'neutral',
}: {
  value: number;
  label: string;
  centerValue?: string;
  size?: number;
  strokeWidth?: number;
  tone?: MetricPillTone;
}) {
  const theme = useTheme();
  const reducedMotion = useReducedMotion();
  const clamped = Math.min(1, Math.max(0, value));
  const percent = Math.round(clamped * 100);
  const half = size / 2;
  const activeColor = theme[METRIC_DOT_COLORS[tone]].val;
  const trackColor = theme.surface3.val;
  const progress = useSharedValue(Platform.OS === 'web' || reducedMotion ? clamped : 0);

  useEffect(() => {
    if (Platform.OS === 'web' || reducedMotion) {
      progress.value = clamped;
      return;
    }
    progress.value = withTiming(clamped, { duration: 480, easing: Easing.out(Easing.cubic) });
    return () => cancelAnimation(progress);
  }, [clamped, progress, reducedMotion]);

  // In CSS/RN circular borders, top+right borders span -45deg..+135deg (not 0..180deg), so rotating
  // from -135deg (fully clipped) to +45deg (full 180deg semicircle) gives exact 0%..50% and 50%..100% arcs.
  const rightArcStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${Math.min(progress.value, 0.5) * 360 - 135}deg` }],
  }));
  const leftArcStyle = useAnimatedStyle(() => ({
    opacity: progress.value > 0.5 ? 1 : 0,
    transform: [{ rotate: `${Math.max(0, progress.value - 0.5) * 360 - 135}deg` }],
  }));

  const rightDeg = `${Math.min(clamped, 0.5) * 360 - 135}deg`;
  const leftDeg = `${Math.max(0, clamped - 0.5) * 360 - 135}deg`;
  const useStaticWeb = Platform.OS === 'web' || reducedMotion;

  return (
    <YStack
      width={size}
      height={size}
      position="relative"
      items="center"
      justify="center"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <RNView
        style={{
          position: 'absolute',
          width: size,
          height: size,
          borderRadius: half,
          borderWidth: strokeWidth,
          borderColor: trackColor,
        }}
      />
      {/* Right semicircle (0%..50%) */}
      <RNView style={{ position: 'absolute', top: 0, right: 0, width: half, height: size, overflow: 'hidden' }}>
        {useStaticWeb ? (
          <RNView
            style={{
              position: 'absolute',
              top: 0,
              right: 0,
              width: size,
              height: size,
              borderRadius: half,
              borderWidth: strokeWidth,
              borderColor: 'transparent',
              borderTopColor: activeColor,
              borderRightColor: activeColor,
              transform: [{ rotate: rightDeg }],
            }}
          />
        ) : (
          <Animated.View
            style={[
              {
                position: 'absolute',
                top: 0,
                right: 0,
                width: size,
                height: size,
                borderRadius: half,
                borderWidth: strokeWidth,
                borderColor: 'transparent',
                borderTopColor: activeColor,
                borderRightColor: activeColor,
              },
              rightArcStyle,
            ]}
          />
        )}
      </RNView>
      {/* Left semicircle (50%..100%) */}
      {useStaticWeb ? (
        clamped > 0.5 && (
          <RNView style={{ position: 'absolute', top: 0, left: 0, width: half, height: size, overflow: 'hidden' }}>
            <RNView
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                width: size,
                height: size,
                borderRadius: half,
                borderWidth: strokeWidth,
                borderColor: 'transparent',
                borderBottomColor: activeColor,
                borderLeftColor: activeColor,
                transform: [{ rotate: leftDeg }],
              }}
            />
          </RNView>
        )
      ) : (
        <RNView style={{ position: 'absolute', top: 0, left: 0, width: half, height: size, overflow: 'hidden' }}>
          <Animated.View
            style={[
              {
                position: 'absolute',
                top: 0,
                left: 0,
                width: size,
                height: size,
                borderRadius: half,
                borderWidth: strokeWidth,
                borderColor: 'transparent',
                borderBottomColor: activeColor,
                borderLeftColor: activeColor,
              },
              leftArcStyle,
            ]}
          />
        </RNView>
      )}
      <Text fontSize="4" fontWeight="700" color="text0" style={{ fontVariant: ['tabular-nums'] }}>
        {centerValue ?? `${percent}%`}
      </Text>
    </YStack>
  );
}
