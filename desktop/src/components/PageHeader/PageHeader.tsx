import type { ReactNode } from "react";

import styles from "./PageHeader.module.css";

export interface PageHeaderProps {
  /** The page's only h1, in EB Garamond. */
  title: string;
  /** A small control about what the title names (⋯), kept next to it and out of the h1. */
  titleAction?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ title, titleAction, subtitle, actions }: PageHeaderProps) {
  return (
    <header className={styles.header}>
      <div className={styles.text}>
        {titleAction ? (
          <div className={styles.titleRow}>
            <h1 className={styles.title}>{title}</h1>
            {titleAction}
          </div>
        ) : (
          <h1 className={styles.title}>{title}</h1>
        )}
        {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
      </div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </header>
  );
}
