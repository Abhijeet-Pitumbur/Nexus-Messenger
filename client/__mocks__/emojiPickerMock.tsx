import type {
    HTMLAttributes,
    InputHTMLAttributes,
    ButtonHTMLAttributes,
    PropsWithChildren,
    FC,
} from 'react';

type DivProps = HTMLAttributes<HTMLDivElement>;
type InputProps = InputHTMLAttributes<HTMLInputElement>;
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

type RootProps = PropsWithChildren<
    DivProps & {
        onEmojiSelect?: (payload: { emoji: string }) => void;
        sticky?: boolean;
        className?: string;
    }
>;

type ListProps = PropsWithChildren<
    DivProps & {
        className?: string;
        components?: {
            CategoryHeader?: FC<{ category: { label: string } } & DivProps>;
            Row?: FC<DivProps>;
            Emoji?: FC<{ emoji: { emoji: string } } & ButtonProps>;
        };
    }
>;

export const EmojiPicker = {
    Root: ({ children, className }: RootProps) => (
        <div data-mock="EmojiPicker.Root" className={className}>
            {children}
        </div>
    ),
    Search: (props: InputProps) => <input data-mock="EmojiPicker.Search" {...props} />,
    Viewport: (props: PropsWithChildren<DivProps>) => (
        <div data-mock="EmojiPicker.Viewport" {...props} />
    ),
    Loading: (props: PropsWithChildren<DivProps>) => (
        <div data-mock="EmojiPicker.Loading" {...props} />
    ),
    Empty: (props: PropsWithChildren<DivProps>) => <div data-mock="EmojiPicker.Empty" {...props} />,
    List: ({ children, ...rest }: ListProps) => (
        <div data-mock="EmojiPicker.List" {...rest}>
            {children}
        </div>
    ),
};
