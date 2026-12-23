import { useState, type ReactNode } from 'react';
import { DUE_STATUS_LABELS, UNIT_STATUS_LABELS, type DueStatus, type UnitStatus } from '@fip/core';
import { router } from 'expo-router';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type TextProps,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon, type IconName } from './icon';
import { useTheme, type Theme } from './theme';

/** Everything that can be tapped is at least this tall, for gloved hands. */
export const TAP = 56;
export const FONT = {
  regular: 'Archivo_400Regular',
  semibold: 'Archivo_600SemiBold',
  bold: 'Archivo_700Bold',
  code: 'ArchivoNarrow_700Bold',
};

const SIZES = {
  title: { fontFamily: FONT.bold, fontSize: 26, lineHeight: 31 },
  heading: { fontFamily: FONT.bold, fontSize: 19, lineHeight: 25 },
  strong: { fontFamily: FONT.semibold, fontSize: 17, lineHeight: 23 },
  body: { fontFamily: FONT.regular, fontSize: 17, lineHeight: 24 },
  small: { fontFamily: FONT.regular, fontSize: 15, lineHeight: 21 },
  code: { fontFamily: FONT.code, fontSize: 19, lineHeight: 24, letterSpacing: 0.4 },
};
type Tone = 'ink' | 'ink2' | 'ink3' | 'overdue' | 'due' | 'info' | 'ok';
export function T({ as = 'body', tone, style, ...props }: TextProps & { as?: keyof typeof SIZES; tone?: Tone }) {
  const theme = useTheme();
  const heading = as === 'title' || as === 'heading';
  return (
    <Text
      {...(heading ? { role: 'heading' as const, 'aria-level': as === 'title' ? 1 : 2 } : {})}
      style={[SIZES[as], { color: theme[tone ?? (as === 'small' ? 'ink2' : 'ink')] }, style]}
      {...props}
    />
  );
}

export function Screen({
  title,
  back = true,
  action,
  children,
  footer,
  scroll = true,
  scrollEnabled = true,
}: {
  title?: string;
  back?: boolean;
  action?: ReactNode;
  children: ReactNode;
  /** Stays in reach of the thumb at the bottom. */
  footer?: ReactNode;
  scroll?: boolean;
  scrollEnabled?: boolean;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: theme.ground, paddingTop: insets.top }}
    >
      {title !== undefined && (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            minHeight: TAP,
            paddingRight: 8,
            paddingLeft: back ? 0 : 16,
          }}
        >
          {back && <IconButton icon="back" label="Back" onPress={goBack} />}
          <T as={back ? 'heading' : 'title'} aria-level={1} style={{ flex: 1 }} numberOfLines={2}>
            {title}
          </T>
          {action}
        </View>
      )}
      {scroll ? (
        <ScrollView
          role="main"
          scrollEnabled={scrollEnabled}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            padding: 16,
            paddingTop: 8,
            paddingBottom: 32 + (footer ? 0 : insets.bottom),
            gap: 16,
          }}
        >
          {children}
        </ScrollView>
      ) : (
        <View role="main" style={{ flex: 1 }}>
          {children}
        </View>
      )}
      {footer && (
        <View
          style={{
            padding: 12,
            paddingBottom: 12 + insets.bottom,
            gap: 10,
            backgroundColor: theme.paper,
            borderTopWidth: theme.border,
            borderColor: theme.line,
          }}
        >
          {footer}
        </View>
      )}
    </KeyboardAvoidingView>
  );
}
export const goBack = () => (router.canGoBack() ? router.back() : router.replace('/'));

export function Button({
  children,
  onPress,
  kind = 'secondary',
  icon,
  disabled,
  busy,
}: {
  children: string;
  onPress: () => unknown;
  /** One yellow button per screen: the next thing to do. */
  kind?: 'primary' | 'secondary' | 'danger';
  icon?: IconName;
  disabled?: boolean;
  busy?: boolean;
}) {
  const theme = useTheme();
  // A second tap while the first is being saved must not record the work twice.
  const [running, setRunning] = useState(false);
  const off = disabled || busy || running;
  const color =
    off && !running && !busy
      ? theme.ink3
      : kind === 'danger'
        ? theme.overdue
        : kind === 'primary'
          ? '#15181B'
          : theme.ink;
  return (
    <Pressable
      role="button"
      aria-disabled={off}
      disabled={off}
      onPress={async () => {
        setRunning(true);
        try {
          await onPress();
        } finally {
          setRunning(false);
        }
      }}
      style={({ pressed }) => ({
        minHeight: TAP,
        paddingHorizontal: 18,
        paddingVertical: 12,
        borderRadius: 5,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 10,
        borderWidth: kind === 'primary' && theme.border === 1 ? 0 : theme.border,
        borderColor: kind === 'danger' ? theme.overdue : theme.edge,
        backgroundColor: disabled ? theme.line : kind === 'primary' ? theme.tag : theme.paper,
        opacity: pressed ? 0.7 : 1,
      })}
    >
      {busy || running ? <ActivityIndicator color={color} /> : icon && <Icon name={icon} color={color} />}
      <T as="strong" style={{ color, textAlign: 'center', flexShrink: 1 }}>
        {children}
      </T>
    </Pressable>
  );
}
export function IconButton({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      role="button"
      aria-label={label}
      onPress={onPress}
      style={({ pressed }) => ({
        width: TAP,
        height: TAP,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: pressed ? 0.5 : 1,
      })}
    >
      <Icon name={icon} color={theme.ink} size={26} />
    </Pressable>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const theme = useTheme();
  return (
    <View
      style={[
        {
          backgroundColor: theme.paper,
          borderWidth: theme.border,
          borderColor: theme.line,
          borderRadius: 5,
          padding: 14,
          gap: 10,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

const NOTICE = {
  info: ['infoWash', 'info', 'info'],
  warning: ['dueWash', 'due', 'warning'],
  error: ['overdueWash', 'overdue', 'warning'],
  ok: ['okWash', 'ok', 'check'],
} as const satisfies Record<string, [keyof Theme, Tone, IconName]>;
export function Notice({ kind, children }: { kind: keyof typeof NOTICE; children: ReactNode }) {
  const theme = useTheme();
  const [wash, tone, icon] = NOTICE[kind];
  return (
    <View
      role={kind === 'error' ? 'alert' : 'status'}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        borderRadius: 5,
        backgroundColor: theme[wash],
        borderWidth: theme.border,
        borderColor: theme[tone],
      }}
    >
      <Icon name={icon} color={theme[tone]} />
      <View style={{ flex: 1, gap: 8 }}>
        {typeof children === 'string' ? <T style={{ color: theme[tone] }}>{children}</T> : children}
      </View>
    </View>
  );
}

const STATES = {
  overdue: ['overdueWash', 'overdue', 'warning'],
  needs_info: ['infoWash', 'info', 'warning'],
  due: ['dueWash', 'due', 'clock'],
  current: ['okWash', 'ok', 'check'],
} as const satisfies Record<DueStatus, [keyof Theme, Tone, IconName]>;
function Pill({ look, children }: { look: readonly [keyof Theme, Tone, IconName]; children: string }) {
  const theme = useTheme();
  const [wash, tone, icon] = look;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        alignSelf: 'flex-start',
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 3,
        backgroundColor: theme[wash],
      }}
    >
      <Icon name={icon} size={15} color={theme[tone]} />
      <T as="small" style={{ color: theme[tone], fontFamily: FONT.semibold }}>
        {children}
      </T>
    </View>
  );
}
export const DuePill = ({ status }: { status: DueStatus }) => (
  <Pill look={STATES[status]}>{DUE_STATUS_LABELS[status]}</Pill>
);
export const UnitPill = ({ unit }: { unit: { status: UnitStatus; dueStatus: DueStatus } }) =>
  unit.status === 'in_service' ? (
    <DuePill status={unit.dueStatus} />
  ) : (
    <Pill look={unit.status === 'missing' ? STATES.overdue : STATES.needs_info}>{UNIT_STATUS_LABELS[unit.status]}</Pill>
  );
export const ResultPill = ({ passed }: { passed: boolean }) => (
  <Pill look={passed ? STATES.current : STATES.overdue}>{passed ? 'Passed' : 'Failed'}</Pill>
);
export const WaitingPill = () => <Pill look={['infoWash', 'info', 'sync']}>Waiting to send</Pill>;

/** The tag code as it is printed on the unit. */
export const Code = ({ children }: { children: string | null }) =>
  children ? <T as="code">{children}</T> : <T as="strong">No tag</T>;

export function Field({
  label,
  hint,
  error,
  ...props
}: TextInputProps & { label: string; hint?: string; error?: string }) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 5 }}>
      <T as="strong">{label}</T>
      {hint && <T as="small">{hint}</T>}
      <TextInput
        aria-label={label}
        placeholderTextColor={theme.ink3}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        {...props}
        style={{
          minHeight: props.multiline ? 96 : TAP,
          paddingHorizontal: 12,
          paddingVertical: 12,
          borderRadius: 5,
          borderWidth: focused || error ? 2 : theme.border,
          borderColor: error ? theme.overdue : focused ? theme.ink : theme.edge,
          backgroundColor: theme.paper,
          color: theme.ink,
          fontFamily: FONT.regular,
          fontSize: 17,
          textAlignVertical: props.multiline ? 'top' : 'center',
        }}
      />
      {error && (
        <T as="small" tone="overdue" role="alert">
          {error}
        </T>
      )}
    </View>
  );
}

export function Choice<V extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [V, string])[];
  value: V | null;
  onChange: (value: V) => void;
}) {
  const theme = useTheme();
  return (
    <View role="radiogroup" aria-label={label} style={{ gap: 8 }}>
      <T as="strong">{label}</T>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {options.map(([key, text]) => (
          <Pressable
            key={key}
            role="radio"
            aria-checked={value === key}
            onPress={() => onChange(key)}
            style={{
              minHeight: 48,
              paddingHorizontal: 14,
              justifyContent: 'center',
              borderRadius: 5,
              borderWidth: value === key ? 2 : theme.border,
              borderColor: value === key ? theme.ink : theme.edge,
              backgroundColor: value === key ? theme.tag : theme.paper,
            }}
          >
            <T as={value === key ? 'strong' : 'body'} style={value === key ? { color: '#15181B' } : undefined}>
              {text}
            </T>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** A whole row that opens something. */
export function LinkRow({ onPress, children }: { onPress: () => void; children: ReactNode }) {
  const theme = useTheme();
  return (
    <Pressable
      role="link"
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: TAP,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 16,
        paddingVertical: 14,
        backgroundColor: pressed ? theme.tagWash : theme.paper,
        borderBottomWidth: theme.border,
        borderColor: theme.line,
      })}
    >
      <View style={{ flex: 1, gap: 4 }}>{children}</View>
      <Icon name="next" size={18} color={theme.ink3} />
    </Pressable>
  );
}
/** The whole row switches, not only the small knob. */
export function Toggle({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      role="switch"
      aria-label={label}
      aria-checked={value}
      onPress={() => onChange(!value)}
      style={{ minHeight: TAP, flexDirection: 'row', alignItems: 'center', gap: 12 }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <T as="strong">{label}</T>
        <T as="small">{hint}</T>
      </View>
      <View
        style={{
          width: 60,
          height: 34,
          borderRadius: 5,
          borderWidth: 2,
          borderColor: theme.ink,
          backgroundColor: value ? theme.ink : theme.paper,
          alignItems: value ? 'flex-end' : 'flex-start',
          padding: 3,
        }}
      >
        <View style={{ width: 24, flex: 1, borderRadius: 3, backgroundColor: value ? theme.tag : theme.ink }} />
      </View>
    </Pressable>
  );
}
export const Row = ({ children, wrap }: { children: ReactNode; wrap?: boolean }) => (
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: wrap ? 'wrap' : 'nowrap' }}>
    {children}
  </View>
);
export const Grow = ({ children }: { children: ReactNode }) => <View style={{ flex: 1, gap: 2 }}>{children}</View>;

export function Loading() {
  const theme = useTheme();
  return (
    <View
      style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.ground, padding: 32 }}
    >
      <ActivityIndicator size="large" color={theme.ink} aria-label="Loading" />
    </View>
  );
}
