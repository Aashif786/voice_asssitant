import React, { useEffect, useState, type ReactNode } from "react";
import {
  Keyboard,
  KeyboardAvoidingView as RNKeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  type KeyboardAvoidingViewProps,
  type ScrollViewProps,
} from "react-native";

/**
 * Universal safe keyboard provider for Expo Go and bare React Native.
 * Prevents native module linking errors in Expo Go where react-native-keyboard-controller is unavailable.
 */
export function KeyboardProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export function KeyboardAvoidingView(props: KeyboardAvoidingViewProps) {
  const { behavior, style, children, ...rest } = props;
  return (
    <RNKeyboardAvoidingView
      behavior={behavior || (Platform.OS === "ios" ? "padding" : "height")}
      style={style}
      {...rest}
    >
      {children}
    </RNKeyboardAvoidingView>
  );
}

export function KeyboardAwareScrollView(props: ScrollViewProps & { bottomOffset?: number }) {
  const { bottomOffset = 0, keyboardShouldPersistTaps = "handled", contentContainerStyle, style, ...rest } = props;
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const showSub = Keyboard.addListener(showEvent, (e) => {
      setKeyboardHeight(e.endCoordinates?.height ?? 0);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const flattened = StyleSheet.flatten(contentContainerStyle) || {};
  const basePaddingBottom = typeof flattened.paddingBottom === "number" ? flattened.paddingBottom : 0;
  const extraPadding = keyboardHeight > 0 ? bottomOffset : 0;

  return (
    <RNKeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      style={styles.avoiding}
      keyboardVerticalOffset={Platform.OS === "ios" ? bottomOffset : 0}
    >
      <ScrollView
        keyboardShouldPersistTaps={keyboardShouldPersistTaps}
        automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        style={style}
        contentContainerStyle={[
          contentContainerStyle,
          extraPadding > 0 && { paddingBottom: basePaddingBottom + extraPadding },
        ]}
        {...rest}
      />
    </RNKeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  avoiding: { flex: 1 },
});
