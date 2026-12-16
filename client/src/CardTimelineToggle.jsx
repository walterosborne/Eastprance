import { ToggleButton, ToggleButtonGroup } from '@mui/material';

const timelineToggleGroupSx = {
  width: '100%',
  minWidth: 0,
  maxWidth: '100%',
  display: 'flex',
  alignItems: 'stretch',
  backgroundColor: 'var(--surface-muted)',
  border: '1px solid var(--border)',
  borderRadius: '14px',
  padding: '0.2rem',
  overflow: 'hidden',
  '& .MuiToggleButtonGroup-grouped': {
    flex: '1 1 0',
    minWidth: 0,
    margin: 0,
    border: 0
  }
};

const timelineToggleButtonSx = {
  minWidth: 0,
  border: 0,
  borderRadius: '10px !important',
  color: 'var(--text-primary)',
  fontSize: 'clamp(0.58rem, 3.2cqi, 0.8rem)',
  fontWeight: 600,
  lineHeight: 1.1,
  px: 0.2,
  py: 0.8,
  textTransform: 'none',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  '&.Mui-selected': {
    backgroundColor: 'var(--selected-bg)',
    color: 'var(--selected-text)'
  },
  '&.Mui-selected:hover': {
    backgroundColor: 'var(--selected-bg)'
  }
};

export default function CardTimelineToggle({ value, onChange, options }) {
  return (
    <ToggleButtonGroup
      value={value}
      exclusive
      fullWidth
      onChange={(_event, nextMode) => {
        if (nextMode) onChange(nextMode);
      }}
      sx={timelineToggleGroupSx}
      aria-label="Timeline"
    >
      {Object.entries(options).map(([mode, config]) => (
        <ToggleButton
          key={mode}
          value={mode}
          sx={timelineToggleButtonSx}
          title={config.label}
          aria-label={config.label}
        >
          {config.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}
