import React, { forwardRef, useImperativeHandle, useRef } from 'react';
import {
  ScrollView,
  ScrollViewProps,
  StyleSheet,
  ViewStyle,
  Platform,
} from 'react-native';
import { useKeyboard } from '../hooks/useKeyboard';

export interface KeyboardAwareScrollViewProps extends ScrollViewProps {
  extraScrollHeight?: number;
}

export const KeyboardAwareScrollView = forwardRef<React.ComponentRef<typeof ScrollView>, KeyboardAwareScrollViewProps>(
  (
    {
      children,
      contentContainerStyle,
      extraScrollHeight = 40,
      keyboardShouldPersistTaps = 'handled',
      ...restProps
    },
    ref
  ) => {
    const internalScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
    const { keyboardHeight, isKeyboardVisible } = useKeyboard();

    useImperativeHandle(ref, () => internalScrollRef.current as React.ComponentRef<typeof ScrollView>);

    // Compute dynamic bottom padding when the keyboard is open
    const flattenedContentStyle = StyleSheet.flatten(contentContainerStyle) as ViewStyle || {};
    const basePaddingBottom =
      typeof flattenedContentStyle.paddingBottom === 'number'
        ? flattenedContentStyle.paddingBottom
        : 20;

    const dynamicPaddingBottom = isKeyboardVisible
      ? basePaddingBottom + keyboardHeight + extraScrollHeight
      : basePaddingBottom;

    return (
      <ScrollView
        ref={internalScrollRef}
        keyboardShouldPersistTaps={keyboardShouldPersistTaps}
        automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
        decelerationRate="normal"
        scrollEventThrottle={16}
        overScrollMode="never"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          contentContainerStyle,
          { paddingBottom: dynamicPaddingBottom },
        ]}
        {...restProps}
      >
        {children}
      </ScrollView>
    );
  }
);

KeyboardAwareScrollView.displayName = 'KeyboardAwareScrollView';
