/**
 * 拍照判分出的错：没接上 AI、看不了图、额度不够给按钮（不用红字），其余写一句红字。
 */
import { budgetError } from '../../api/budget'
import { errorMessage } from '../../api/client'
import { modelKeyRequired, modelVisionRequired } from '../../api/model-errors'
import { ConnectAiButton } from '../ui/ConnectAi'
import { RaiseBudgetButton } from '../ui/RaiseBudget'

/** actions=false：只写一句（考场里不给去设置页的按钮） */
export function PhotoError({ error, onRetry, actions = true }: { error: unknown; onRetry?: () => void; actions?: boolean }) {
  const budget = budgetError(error)
  const needKey = modelKeyRequired(error)
  const needVision = modelVisionRequired(error)
  const soft = needKey || needVision || !!budget
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
      <span className={soft ? 'text-muted-foreground' : 'text-destructive'}>
        {needKey ? '拍照判分要先接上 AI' : needVision ? '现在的模型看不了图' : errorMessage(error)}
      </span>
      {actions && needKey && <ConnectAiButton />}
      {actions && needVision && <ConnectAiButton vision />}
      {actions && budget && budget.editable !== false && onRetry && <RaiseBudgetButton onRaised={onRetry} />}
    </div>
  )
}
