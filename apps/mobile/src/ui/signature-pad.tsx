import { useMemo, useRef, useState } from 'react';
import { signaturePng, type NewFile, type Point } from '@fip/sync-client';
import { PanResponder, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { newId } from '../lib/session';
import { Button, Row, T } from './kit';
import { useTheme } from './theme';

const HEIGHT = 190;
export interface Drawing {
  strokes: Point[][];
  width: number;
}
export const toFile = ({ strokes, width }: Drawing): NewFile => ({
  id: newId(),
  kind: 'signature',
  contentType: 'image/png',
  bytes: signaturePng(strokes, Math.round(width), HEIGHT),
});

export function SignaturePad({
  label,
  value,
  onChange,
  onActive,
}: {
  label: string;
  value: Drawing | null;
  onChange: (value: Drawing | null) => void;
  onActive: (drawing: boolean) => void;
}) {
  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const [live, setLive] = useState<Point[]>([]);
  const state = useRef({ strokes: [] as Point[][], current: [] as Point[], width: 0, onChange, onActive });
  Object.assign(state.current, { strokes: value?.strokes ?? [], width, onChange, onActive });
  const pan = useMemo(() => {
    const point = (event: { nativeEvent: { locationX: number; locationY: number } }) => ({
      x: event.nativeEvent.locationX,
      y: event.nativeEvent.locationY,
    });
    const end = () => {
      const s = state.current;
      s.onActive(false);
      if (s.current.length) s.onChange({ strokes: [...s.strokes, s.current], width: s.width });
      s.current = [];
      setLive([]);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (event) => {
        state.current.onActive(true);
        state.current.current = [point(event)];
      },
      onPanResponderMove: (event) => {
        state.current.current = [...state.current.current, point(event)];
        setLive(state.current.current);
      },
      onPanResponderRelease: end,
      onPanResponderTerminate: end,
    });
  }, []);
  const path = (stroke: Point[]) =>
    stroke.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('') + 'l0.1 0';
  return (
    <View style={{ gap: 8 }}>
      <View
        aria-label={label}
        role="img"
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        style={{
          height: HEIGHT,
          backgroundColor: '#FFFFFF',
          borderWidth: Math.max(theme.border, 1),
          borderColor: theme.edge,
          borderRadius: 5,
          overflow: 'hidden',
        }}
        {...pan.panHandlers}
      >
        <View pointerEvents="none" style={{ flex: 1 }}>
          <Svg width="100%" height="100%">
            <Path d={`M16 ${HEIGHT - 44}H${Math.max(16, width - 16)}`} stroke="#7D878E" strokeWidth={1.5} />
            {[...(value?.strokes ?? []), live].map(
              (stroke, i) =>
                stroke.length > 0 && (
                  <Path
                    key={i}
                    d={path(stroke)}
                    stroke="#15181B"
                    strokeWidth={3}
                    fill="none"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ),
            )}
          </Svg>
        </View>
      </View>
      <Row>
        <View style={{ flex: 1 }}>
          <T as="small">{value ? 'Signed' : 'Sign with a finger above the line'}</T>
        </View>
        {value && <Button onPress={() => onChange(null)}>Clear</Button>}
      </Row>
    </View>
  );
}
